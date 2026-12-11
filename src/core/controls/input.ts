import { expect } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { unique } from './locator.ts';

async function controlAction<T>(message: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch {
    // Playwright errors can include the locator, actual value, or attachment path.
    throw new Error(message);
  }
}

export function normalizeSpaces(displayed: string): string {
  return displayed.trim().replace(/\s+/gu, ' ');
}

export async function radioGroupValue(group: Locator, optionName: string, timeoutMs = 4000): Promise<void> {
  const container = await unique(group, timeoutMs, '单选组');
  const radio = await unique(container.getByRole('radio', { name: optionName, exact: true }), timeoutMs, '单选项');
  await controlAction('单选项操作或选中状态校验失败。', async () => {
    if (!await radio.isChecked({ timeout: timeoutMs })) await radio.click({ timeout: timeoutMs });
    await expect(radio).toBeChecked({ timeout: timeoutMs });
  });
}

interface FileValueOptions {
  timeoutMs?: number;
  verify?: () => Promise<void>;
}

export async function fileValue(input: Locator, filePath: string | null,
  { timeoutMs = 4000, verify }: FileValueOptions = {},
): Promise<void> {
  const target = await unique(input, timeoutMs, '文件上传输入框');
  const nativeInput = await controlAction('无法读取文件控件类型。', () => target.evaluate(element =>
    element instanceof HTMLInputElement && element.type === 'file', undefined, { timeout: timeoutMs }));
  if (!nativeInput) throw new Error('上传控件必须为 input[type="file"]。');
  await controlAction('文件上传或清空失败，请核查附件是否可读与控件状态。', () =>
    target.setInputFiles(filePath ?? [], { timeout: timeoutMs }));
  await controlAction('文件上传或清空后的状态校验失败。', async () => {
    if (verify) {
      await verify();
      return;
    }
    await expect.poll(() => target.evaluate(element => (element as HTMLInputElement).files?.length,
      undefined, { timeout: timeoutMs }), { timeout: timeoutMs }).toBe(filePath === null ? 0 : 1);
  });
}

export async function richTextValue(editor: Locator, value: string | null, timeoutMs = 4000,
  normalize: (text: string) => string = normalizeSpaces,
): Promise<void> {
  const target = await unique(editor.filter({ visible: true }), timeoutMs, '富文本编辑器');
  const text = value ?? '';
  await controlAction('富文本填写或回读校验失败。', async () => {
    const expected = normalize(text);
    const isNativeInput = await target.evaluate(element =>
      element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement, undefined, { timeout: timeoutMs });
    await target.fill(text, { timeout: timeoutMs });
    await expect.poll(async () => {
      const displayed = await (isNativeInput ? target.inputValue({ timeout: timeoutMs }) : target.innerText({ timeout: timeoutMs }));
      return normalize(displayed) === expected;
    }, { timeout: timeoutMs }).toBe(true);
  });
}

interface CalendarDateHooks {
  panel: Locator;
  selectDate: (panel: Locator, isoDate: string) => Promise<void>;
  readDisplayed: () => Promise<string>;
  clear?: () => Promise<void>;
}

function validCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function calendarDateValue(trigger: Locator, isoDate: string | null, hooks: CalendarDateHooks,
  timeoutMs = 4000,
): Promise<void> {
  if (isoDate !== null && !validCalendarDate(isoDate)) throw new Error('日期应为有效的 YYYY-MM-DD。');
  const target = await unique(trigger, timeoutMs, '日历触发控件');
  if (isoDate === null) {
    if (!hooks.clear) throw new Error('日历控件未配置清空操作。');
    await controlAction('日历清空失败。', hooks.clear);
  } else {
    await controlAction('无法打开日历面板。', () => target.click({ timeout: timeoutMs }));
    const panel = await unique(hooks.panel.filter({ visible: true }), timeoutMs, '可见日历面板');
    await controlAction('日历选日失败或面板尚未收起。', async () => {
      await hooks.selectDate(panel, isoDate);
      await expect(panel).toBeHidden({ timeout: timeoutMs });
    });
  }
  await controlAction('日历显示日期回读校验失败。', () => expect.poll(async () =>
    (await hooks.readDisplayed()) === (isoDate ?? ''), { timeout: timeoutMs }).toBe(true));
}

export async function ensureDetailRowByKey(container: Locator, matchRow: (container: Locator) => Locator,
  insert: () => Promise<void>, timeoutMs = 4000,
): Promise<Locator> {
  const scope = await unique(container, timeoutMs, '明细容器');
  const row = await controlAction('无法按业务键定位明细行。', async () => matchRow(scope));
  const count = await controlAction('无法读取业务键匹配的明细行。', () => row.count());
  if (count > 1) throw new Error(`控件定位命中 ${count} 项，请核查明细行的业务键是否唯一。`);
  if (count === 0) await controlAction('新增明细行失败。', insert);
  return unique(row, timeoutMs, '业务键明细行');
}
