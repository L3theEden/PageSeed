import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { radioGroupValue, unique } from '../../core/controls/form.ts';
import { navigate } from '../../core/environment.ts';
import type { Environment, FieldProgress, Progress, SeedOutcome } from '../../core/module.ts';

type FilingSection = 'admin' | 'section/a' | 'section/b';

export async function openFilingPage(page: Page, environment: Environment, section: FilingSection,
  params?: Readonly<Record<string, string>>,
) {
  const id = params?.filing_id;
  if (!id || !/^FLG-\d+$/.test(id)) throw new Error('请通过 --param filing_id 提供已创建的申报编号。');
  await navigate(page, new URL(`/filing/${id}/${section}`, environment.baseUrl).href, environment);
}

export async function selectCode(control: Locator, value: string | null) {
  const select = await unique(control);
  await select.selectOption(value ?? '');
  await expect(select).toHaveValue(value ?? '');
}

export const filingChoice = {
  kind: 'enum', clearable: false, requiredForSeed: true,
  options: [{ code: 'YES', label: '是', aliases: ['是'] }, { code: 'NO', label: '否', aliases: ['否'] }],
} as const;

export async function fillChoice(group: Locator, value: 'YES' | 'NO') {
  await radioGroupValue(group, value === 'YES' ? 'Yes' : 'No');
}

export async function readChoice(group: Locator) {
  const selected = group.getByRole('radio', { checked: true });
  const code = await selected.inputValue();
  if (code !== 'YES' && code !== 'NO') throw new Error('申报单选值不在页面契约中。');
  return code;
}

export async function writeField(progress: Progress, module: string, field: string, write: () => Promise<void>,
  location?: Pick<FieldProgress, 'detail' | 'lineNo'>,
) {
  const step = `${module}.fill.${field}`;
  progress(step, undefined, { field, ...location, stage: 'started' });
  await write();
  progress(step, undefined, { field, ...location, stage: 'verified' });
}

interface UpdateOptions {
  section: FilingSection;
  button: Locator;
  reference: Locator;
  expected: unknown;
  read(record: Record<string, unknown>): { reference: unknown; value: unknown; evidence: Record<string, unknown> };
}

export async function updateFiling(page: Page, options: UpdateOptions, progress: Progress): Promise<SeedOutcome> {
  const match = /^\/filing\/(FLG-\d+)\/(admin|section\/[ab])$/.exec(new URL(page.url()).pathname);
  if (!match?.[1] || match[2] !== options.section) throw new Error('当前页面与目标申报章节不匹配。');
  const id = match[1];
  const submitUrl = new URL(`/filing/${id}/${options.section}`, page.url()).href;
  const lookup = new URL(`/api/filings/${id}`, page.url()).href;
  const reference = randomUUID();
  const field = await unique(options.reference);
  await field.evaluate((input, value) => {
    if (!(input instanceof HTMLInputElement)) throw new Error('申报回执关联字段缺失。');
    input.value = value;
  }, reference);
  progress('submit.correlation', { lookup, submitRef: reference });

  async function readBack(recovered: boolean): Promise<SeedOutcome> {
    const response = await page.request.get(lookup, { timeout: 3_000 });
    if (!response.ok()) throw new Error('申报记录查询未成功。');
    const record = await response.json() as Record<string, unknown>;
    const verified = options.read(record);
    if (record.id !== id || verified.reference !== reference || !isDeepStrictEqual(verified.value, options.expected)) {
      throw new Error('申报记录或本次提交关联号读回不符。');
    }
    return { status: 'created', businessId: id, evidence: { record: { id, ...verified.evidence }, url: lookup, recovered } };
  }

  try {
    const [response] = await Promise.all([
      page.waitForResponse(receipt => receipt.url() === submitUrl && receipt.request().method() === 'POST', { timeout: 7_000 }),
      options.button.click({ timeout: 7_000 }),
    ]);
    if ([400, 401, 403, 404, 409, 422].includes(response.status())) {
      return { status: 'rejected', reason: `申报章节提交被拒绝（HTTP ${response.status()}），请核对页面提示。` };
    }
    if (response.status() !== 200) throw new Error('未收到成功的申报章节回执。');
    return await readBack(false);
  } catch {
    progress('submit.reconcile', { lookup, submitRef: reference });
    try {
      return await readBack(true);
    } catch {
      return { status: 'unknown', reason: '无法确认本次章节提交，请按申报编号核查。', lookup };
    }
  }
}
