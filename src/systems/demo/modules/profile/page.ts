import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { PageModule, Progress, SeedOutcome } from '../../../../core/module.ts';
import type { WorkbookCase } from '../../../../core/workbook.ts';
import { profileSchema } from './schema.ts';

const fields = Object.keys(profileSchema.fields) as (keyof typeof profileSchema.fields)[];

async function fillProfile(page: Page, input: WorkbookCase, progress: Progress) {
  for (const field of fields) {
    const value = input.values[field];
    if (value === undefined) continue;
    progress(`profile.fill.${field}`);
    const control = page.getByTestId(field);
    if (field === 'active') {
      if (typeof value !== 'boolean') throw new Error('active 为二态复选框，清空请填写 FALSE');
      await control.setChecked(value);
      await expect(control).toHaveJSProperty('checked', value);
    } else {
      const expected = value === null ? '' : String(value);
      await control.fill(expected);
      await expect(control).toHaveValue(expected);
    }
  }
}

async function readProfileForm(page: Page) {
  return {
    employee_code: await page.getByTestId('employee_code').inputValue(),
    display_name: await page.getByTestId('display_name').inputValue(),
    start_date: await page.getByTestId('start_date').inputValue(),
    allowance: Number(await page.getByTestId('allowance').inputValue()),
    active: await page.getByTestId('active').isChecked(),
    note: await page.getByTestId('note').inputValue(),
  };
}

type ProfileRecord = Awaited<ReturnType<typeof readProfileForm>> & {
  id: string;
  status: string;
  correlation_ref: string;
};

async function confirmProfile(page: Page, id: string, expected: Omit<ProfileRecord, 'id'>) {
  const url = new URL(`/api/profiles/${encodeURIComponent(id)}`, page.url()).href;
  const receipt = await page.request.get(url, { timeout: 3000 });
  const record = receipt.ok() ? await receipt.json() as ProfileRecord : undefined;
  if (!record || record.id !== id || Object.entries(expected).some(([field, value]) =>
    !isDeepStrictEqual(record[field as keyof ProfileRecord], value))) {
    throw new Error('按业务 ID 读回的记录与提交内容不符');
  }
  return { record, url };
}

async function findProfileId(page: Page, lookup: URL) {
  const response = await page.request.get(lookup.href, { timeout: 3000 });
  const records = response.ok() ? (await response.json() as { records: ProfileRecord[] }).records : [];
  const id = records.length === 1 ? records[0]?.id : undefined;
  if (typeof id !== 'string' || !id) throw new Error('关联号未查到唯一的已保存记录');
  return id;
}

export async function submitProfile(
  page: Page,
  data: WorkbookCase,
  progress: Progress,
  receiptTimeout = 7000,
): Promise<SeedOutcome> {
  for (const field of ['employee_code', 'display_name', 'start_date', 'allowance', 'active'] as const) {
    if (data.values[field] == null) throw new Error(`Seed 需要通过 Excel 提供 ${field}`);
  }
  const correlation = randomUUID();
  await page.getByTestId('correlation_ref').fill(correlation);
  const form = await readProfileForm(page);
  const expected = { ...form, status: form.active ? 'ACTIVE' : 'INACTIVE', correlation_ref: correlation };
  const submitUrl = new URL('/profile', page.url()).href;
  const lookup = new URL('/api/profiles', page.url());
  lookup.searchParams.set('correlation_ref', correlation);
  progress('profile.submit', { correlationRef: correlation, lookup: lookup.href, submittedValues: form });

  try {
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url() === submitUrl && res.request().method() === 'POST', {
        timeout: receiptTimeout,
      }),
      page.getByRole('button', { name: 'Save profile', exact: true }).click({ timeout: receiptTimeout }),
    ]);
    if (response.status() === 422) {
      const body = await response.json() as { error: string };
      return { status: 'rejected', reason: body.error };
    }
    if (!response.ok()) throw new Error(`保存回执 HTTP ${response.status()}`);
    const id = await findProfileId(page, lookup);
    progress('profile.readBack', { businessId: id });
    const evidence = await confirmProfile(page, id, expected);
    return { status: 'created', businessId: id, evidence };
  } catch (error) {
    progress('profile.reconcile', { lookup: lookup.href, error: String(error) });
    try {
      const id = await findProfileId(page, lookup);
      const evidence = await confirmProfile(page, id, expected);
      return { status: 'created', businessId: id, evidence: { ...evidence, recovered: true } };
    } catch (lookupError) {
      progress('profile.reconcile.failed', String(lookupError));
    }
    return { status: 'unknown', reason: String(error), lookup: lookup.href };
  }
}

export const profileModule = {
  schema: profileSchema,
  autoSaveNotice: '创建表单仅在点击 Save profile 后写入。',
  async open(page, environment) {
    await page.goto(new URL('/profile/new', environment.baseUrl).href);
    await expect(page.getByRole('heading', { name: 'Profile', exact: true })).toBeVisible();
  },
  fill: fillProfile,
  seed: submitProfile,
} satisfies PageModule;
