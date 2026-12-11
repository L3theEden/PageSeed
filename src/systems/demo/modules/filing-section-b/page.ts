import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { inFrame, textValue, visibleAlerts } from '../../../../core/controls/form.ts';
import type { PageModule } from '../../../../core/module.ts';
import { assertCaseValid } from '../../../../core/workbook.ts';
import { fillChoice, openFilingPage, readChoice, updateFiling, writeField } from '../../filing.ts';
import { filingSectionBSchema } from './schema.ts';

async function form(page: Page) {
  const frame = await inFrame(page.getByTestId('filing-section-b-frame'));
  return frame.getByRole('form', { name: 'Section B', exact: true });
}

async function readValues(page: Page) {
  const target = await form(page);
  return {
    show_notes: await readChoice(target.getByTestId('show_notes')),
    secondary_notes: await target.getByTestId('secondary_notes').inputValue(),
  };
}

export const filingSectionBModule = {
  schema: filingSectionBSchema,
  dataFile: 'data/demo/filing-section-b.xlsx',
  urlPatterns: ['/filing/*/section/b'],
  fillEffects: { show_notes: ['secondary_notes'] },
  autoSaveNotice: '切换为 No 会清空补充说明。只有点击 Save section B 才会保存。',
  open: (page, environment, params) => openFilingPage(page, environment, 'section/b', params),
  async assertReady(page) { await expect(await form(page)).toBeVisible(); },
  async fill(page, data, progress) {
    const target = await form(page);
    const group = target.getByTestId('show_notes');
    const { show_notes, secondary_notes } = data.values;
    const write = (field: string, action: () => Promise<void>) => writeField(progress, filingSectionBSchema.moduleId, field, action);
    if (show_notes !== undefined) await write('show_notes', () => fillChoice(group, show_notes));
    if (secondary_notes === undefined) return;
    if (await readChoice(group) === 'YES') {
      await write('secondary_notes', () => textValue(target.getByTestId('secondary_notes'), secondary_notes));
    } else if (secondary_notes !== null) {
      throw new Error('请先将页面上的补充说明切换为 Yes，再填写展开的字段。');
    }
  },
  readValues,
  fieldLocator(page, field) {
    const top = new URL(page.url());
    const url = new URL(`${top.pathname}-frame`, top).href;
    const frames = page.frames().filter(frame => frame.parentFrame() === page.mainFrame() && frame.url() === url);
    return frames.length === 1 ? frames[0]!.getByRole('form', { name: 'Section B', exact: true }).getByTestId(field) : undefined;
  },
  async readValidationErrors(page) { return visibleAlerts(await form(page)); },
  async seed(page, data, progress) {
    assertCaseValid(data, filingSectionBSchema, 'seed');
    const target = await form(page);
    return updateFiling(page, {
      section: 'section/b', expected: await readValues(page),
      button: target.getByRole('button', { name: 'Save section B', exact: true }),
      reference: target.getByTestId('submit_ref'),
      read(record) {
        const { submit_ref, role, ...chapter } = (record.sectionB ?? {}) as Record<string, unknown>;
        return { reference: submit_ref, value: chapter, evidence: { sectionB: { ...chapter, submit_ref, role } } };
      },
    }, progress);
  },
} satisfies PageModule<typeof filingSectionBSchema>;
