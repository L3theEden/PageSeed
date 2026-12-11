import { expect } from '@playwright/test';
import type { Frame, FrameLocator, Locator, Page } from '@playwright/test';
import { normalizeSpaces } from './input.ts';
import { unique } from './locator.ts';

export { calendarDateValue, ensureDetailRowByKey, fileValue, normalizeSpaces, radioGroupValue, richTextValue } from './input.ts';
export { unique } from './locator.ts';
export { chooseCascade, choosePortalOption } from './select.ts';

type ValueNormalizer = (displayed: string) => string;

export async function textValue(control: Locator, value: string | number | null,
  timeout: number | ValueNormalizer = 4000, normalizer?: ValueNormalizer,
) {
  const timeMs = typeof timeout === 'number' ? timeout : 4000;
  const normalize = typeof timeout === 'function' ? timeout : normalizer;
  const expected = value == null ? '' : String(value);
  const target = await unique(control, timeMs);
  await target.fill(expected, { timeout: timeMs });
  if (!normalize) {
    await expect(target).toHaveValue(expected, { timeout: timeMs });
    return;
  }
  await target.blur({ timeout: timeMs });
  await expect.poll(async () => normalize(await target.inputValue({ timeout: timeMs })), { timeout: timeMs })
    .toBe(normalize(expected));
}

export function normalizeMoney(displayed: string): string {
  const trimmed = normalizeSpaces(displayed);
  const stripped = trimmed.replace(/^([+-]?)\s*\p{Sc}\s*/u, '$1').replace(/\s*\p{Sc}$/u, '');
  const amount = /^([+-]?)(\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?: \d{3})+)(?:\.(\d+))?$/u.exec(stripped);
  if (!amount) return trimmed;
  const whole = amount[2]!.replace(/[, ]/gu, '').replace(/^0+(?=\d)/u, '');
  const fraction = (amount[3] ?? '').replace(/0+$/u, '');
  const sign = amount[1] === '-' && (whole !== '0' || fraction) ? '-' : '';
  return `${sign}${whole}${fraction ? `.${fraction}` : ''}`;
}

export async function visibleAlerts(container: Page | Locator,
  selector = '[role="alert"], [aria-live="assertive"]',
): Promise<string[]> {
  const texts = await container.locator(selector).filter({ visible: true }).allInnerTexts();
  return [...new Set(texts.map(text => text.trim()).filter(Boolean))];
}

export async function waitForSettled(page: Page, loadingLocator: Locator, timeoutMs = 4000) {
  const deadline = performance.now() + timeoutMs;
  await page.waitForLoadState('domcontentloaded', { timeout: timeoutMs });
  await expect(loadingLocator.filter({ visible: true })).toHaveCount(0,
    { timeout: Math.max(1, deadline - performance.now()) });
}

export async function switchTab(container: Page | Locator, tabName: string, timeoutMs = 4000) {
  const tab = await unique(container.getByRole('tab', { name: tabName, exact: true }), timeoutMs);
  await tab.click({ timeout: timeoutMs });
  await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: timeoutMs });
}

async function setSwitch(target: Locator, value: boolean, timeoutMs: number) {
  if (await target.isChecked({ timeout: timeoutMs }) !== value) await target.click({ timeout: timeoutMs });
  await expect(target).toBeChecked({ checked: value, timeout: timeoutMs });
}

export async function switchValue(control: Locator, value: boolean, timeoutMs = 4000) {
  await setSwitch(await unique(control, timeoutMs), value, timeoutMs);
}

export async function checkboxGroupValue(group: Locator, choices: { options: readonly string[]; selected: readonly string[] },
  timeoutMs = 4000,
) {
  const { options, selected } = choices;
  const allowed = new Set(options);
  const wanted = new Set(selected);
  if (allowed.size !== options.length || wanted.size !== selected.length || selected.some(name => !allowed.has(name))) {
    throw new Error('复选组的选项和选中名称应分别唯一，且选中项必须属于该组的可选项。');
  }
  const scope = await unique(group, timeoutMs);
  const controls = await Promise.all(options.map(async name => ({
    control: await unique(scope.getByRole('checkbox', { name, exact: true }), timeoutMs),
    value: wanted.has(name),
  })));
  for (const { control, value } of controls) await setSwitch(control, value, timeoutMs);
  for (const { control, value } of controls) await expect(control).toBeChecked({ checked: value, timeout: timeoutMs });
}

export async function chooseAsync(
  button: Locator, option: Locator, selected: string, timeMs = 4000,
) {
  await (await unique(button, timeMs)).click({ timeout: timeMs });
  await (await unique(option, timeMs)).click({ timeout: timeMs });
  await expect(button).toHaveAttribute('data-value', selected, { timeout: timeMs });
}

export async function clearedValue(control: Locator, timeMs = 4000) {
  await expect(control).toHaveAttribute('data-value', '', { timeout: timeMs });
  return null;
}

export function dialogControl(container: Locator, name: string) {
  return unique(container.getByRole('dialog', { name, exact: true }));
}

export function drawerControl(container: Page | Locator | Frame | FrameLocator, name: string, timeMs = 4000) {
  return unique(container.getByRole('dialog', { name, exact: true }).filter({ visible: true }), timeMs);
}

export async function inFrame(frame: Locator, timeMs = 4000): Promise<FrameLocator> {
  const target = await unique(frame.filter({ visible: true }), timeMs);
  const scope = target.contentFrame();
  const origin = await scope.locator(':root').evaluate(element => element.ownerDocument.defaultView?.origin,
    undefined, { timeout: timeMs });
  if (origin === 'null' || origin !== new URL(frame.page().url()).origin) {
    throw new Error('iframe 与目标页来源不同，无法通过该控件辅助函数填写。');
  }
  return scope;
}

export async function ensureDetailRow(row: Locator, insert: () => Promise<void>) {
  if (await row.count() === 0) await insert();
  return unique(row);
}

export async function removeDetailRow(row: Locator, buttonName: string) {
  const current = await unique(row);
  await (await unique(current.getByRole('button', { name: buttonName, exact: true }))).click();
  await expect(row).toHaveCount(0);
}
