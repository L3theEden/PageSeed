import { expect } from '@playwright/test';
import type { Locator } from '@playwright/test';

export async function unique(control: Locator, timeMs = 4000, safeLabel?: string) {
  if (safeLabel !== undefined) {
    let count = 0;
    try {
      await expect.poll(async () => { count = await control.count(); return count; }, { timeout: timeMs }).toBeGreaterThan(0);
    } catch {
      throw new Error(`无法定位${safeLabel}，请核查页面状态与定位规则。`);
    }
    if (count > 1) throw new Error(`控件定位命中 ${count} 项，请收窄${safeLabel}的定位范围。`);
    return control;
  }
  try {
    await expect(control).toHaveCount(1, { timeout: timeMs });
  } catch (error) {
    const count = await control.count();
    if (count > 1) throw new Error(`控件定位命中 ${count} 项，请收窄定位范围 ${control}`);
    throw error;
  }
  return control;
}
