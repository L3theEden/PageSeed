import { expect } from '@playwright/test';
import type { Locator } from '@playwright/test';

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

export async function textValue(control: Locator, value: string | number | null, timeMs = 4000) {
  const expected = value == null ? '' : String(value);
  await (await unique(control, timeMs)).fill(expected, { timeout: timeMs });
  await expect(control).toHaveValue(expected, { timeout: timeMs });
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
