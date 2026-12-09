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
