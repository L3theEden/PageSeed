import { expect } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { unique } from './locator.ts';

type SelectionReadback =
  | { control: Locator; value: string; kind: 'input' | 'text' }
  | { control: Locator; value: string; kind: 'attribute'; attribute: string };

type OptionLocator = (panel: Locator) => Locator;

interface PortalOptions {
  selected: SelectionReadback;
  search?: { control: Locator; value: string };
  option?: OptionLocator;
  timeoutMs?: number;
}

interface CascadeLevel {
  panel: Locator;
  name: string;
  option?: OptionLocator;
}

async function clickOption({ panel, name, option }: CascadeLevel, timeMs: number) {
  const visible = await unique(panel.filter({ visible: true }), timeMs);
  const target = option
    ? option(visible).filter({ visible: true })
    : visible.getByRole('option', { name, exact: true });
  await (await unique(target, timeMs)).click({ timeout: timeMs });
}

async function assertSelection(selected: SelectionReadback, timeMs: number) {
  const target = await unique(selected.control, timeMs);
  const options = { timeout: timeMs };
  switch (selected.kind) {
    case 'input': await expect(target).toHaveValue(selected.value, options); break;
    case 'text': await expect(target).toHaveText(selected.value, { ...options, useInnerText: true }); break;
    case 'attribute': await expect(target).toHaveAttribute(selected.attribute, selected.value, options); break;
  }
}

export async function choosePortalOption(trigger: Locator, panel: Locator, name: string,
  { selected, search, option, timeoutMs = 4000 }: PortalOptions,
) {
  await (await unique(trigger, timeoutMs)).click({ timeout: timeoutMs });
  if (search) {
    const input = await unique(search.control.filter({ visible: true }), timeoutMs);
    await input.fill(search.value, { timeout: timeoutMs });
  }
  await clickOption({ panel, name, option }, timeoutMs);
  await assertSelection(selected, timeoutMs);
}

export async function chooseCascade(trigger: Locator, levels: readonly CascadeLevel[],
  selected: SelectionReadback, timeMs = 4000,
) {
  if (levels.length === 0) throw new Error('级联选择至少需要一级选项。');
  await (await unique(trigger, timeMs)).click({ timeout: timeMs });
  for (const level of levels) await clickOption(level, timeMs);
  await assertSelection(selected, timeMs);
}
