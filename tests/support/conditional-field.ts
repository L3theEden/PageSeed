import type { Locator } from '@playwright/test';

// Example adapter policy. Only a known version/feature rule can make this field inapplicable.
export function applicability(source: Record<string, unknown>, version: number) {
  if (version < 2) return 'unsupported';
  if (source.enabled === false) return 'disabled';
  if (!Object.hasOwn(source, 'quota')) return 'missing';
  if (source.quota === null) return 'null';
  if (source.enabled !== true) return 'unconfirmed';
  return 'applicable';
}

export async function readQuota(source: Record<string, unknown>, version: number, control: Locator) {
  const reason = applicability(source, version);
  if (reason === 'disabled' || reason === 'unsupported') return { reason };
  if (reason !== 'applicable') throw new Error(`data.quota 适用性待核实（${reason}）`);
  if (await control.count() !== 1 || !await control.isVisible()) throw new Error('data.quota 读取阶段无法确认唯一可见控件');
  const value = await control.inputValue().catch(() => { throw new Error('data.quota 读取失败'); });
  return { reason, value };
}
