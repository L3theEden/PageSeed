import type { Page } from '@playwright/test';
import type { PageModule } from './module.ts';

export interface FieldComparison {
  field: string;
  lineNo?: number;
  detail?: string;
  action: string;
  before: unknown;
  after: unknown;
  linkedChange: boolean;
  changed: boolean;
}

export async function highlightFill(page: Page, module: PageModule, comparisons: readonly FieldComparison[]) {
  const changed = comparisons.filter(entry => entry.changed);
  if (!comparisons.length) return;
  if (module.fieldLocator) {
    for (const field of changed) {
      const locator = module.fieldLocator(page, field.field, field.lineNo, field.detail);
      if (!locator || await locator.count().catch(() => 0) !== 1) continue;
      await locator.evaluate(element => {
        element.animate([
          { outline: '2px solid #087f78', outlineOffset: '3px' },
          { outline: '2px solid #087f78', outlineOffset: '3px', offset: 0.78 },
          { outline: '2px solid transparent', outlineOffset: '3px' },
        ], { duration: 2500 });
      }, undefined, { timeout: 450 }).catch(() => undefined);
    }
  }
  const counts = {
    written: changed.filter(entry => entry.action === '填写').length,
    cleared: changed.filter(entry => entry.action === '清空').length,
    skipped: comparisons.filter(entry => entry.action.startsWith('跳过')).length,
    linked: comparisons.filter(entry => entry.linkedChange).length,
  };
  await page.evaluate(({ written, cleared, skipped, linked }) => {
    document.querySelector('[data-pageseed-overlay="fill-summary"]')?.remove();
    const host = document.createElement('div');
    host.dataset.pageseedOverlay = 'fill-summary';
    host.style.cssText = 'all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483647;pointer-events:none';
    const shadow = host.attachShadow({ mode: 'open' });
    const text = document.createElement('div');
    text.setAttribute('role', 'status');
    text.style.cssText = 'font:14px system-ui;color:#fff;background:#13383b;border:1px solid #4b777b;border-radius:8px;padding:11px 15px;box-shadow:0 4px 14px #0003;transition:opacity 350ms';
    text.textContent = `PageSeed · 已填 ${written} 项 · 清空 ${cleared} 项 · 跳过 ${skipped} 项 · 联动 ${linked} 项`;
    shadow.append(text);
    document.documentElement.append(host);
    setTimeout(() => { text.style.opacity = '0'; }, 3650);
    setTimeout(() => host.remove(), 4000);
  }, counts).catch(() => undefined);
}
