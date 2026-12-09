import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

type ValueNormalizer = (displayed: string) => string;

export async function unique(control: Locator, timeMs = 4000) {
  try {
    await expect(control).toHaveCount(1, { timeout: timeMs });
  } catch (error) {
    const count = await control.count();
    if (count > 1) throw new Error(`控件定位命中 ${count} 项，请收窄定位范围 ${control}`);
    throw error;
  }
  return control;
}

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

export function normalizeSpaces(displayed: string): string {
  return displayed.trim().replace(/\s+/gu, ' ');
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

export async function ensureDetailRow(row: Locator, insert: () => Promise<void>) {
  if (await row.count() === 0) await insert();
  return unique(row);
}

export async function removeDetailRow(row: Locator, buttonName: string) {
  const current = await unique(row);
  await (await unique(current.getByRole('button', { name: buttonName, exact: true }))).click();
  await expect(row).toHaveCount(0);
}
