import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { basename } from 'node:path';
import { calendarDateValue, ensureDetailRowByKey, fileValue, richTextValue, textValue, unique, visibleAlerts } from '../../../../core/controls/form.ts';
import type { PageModule } from '../../../../core/module.ts';
import { assertCaseValid } from '../../../../core/workbook.ts';
import { fillChoice, openFilingPage, readChoice, updateFiling, writeField } from '../../filing.ts';
import { externalPartyFields, filingSectionASchema } from './schema.ts';

const detailColumns = { members: ['member_code', 'member_name'], attachments: ['document_name', 'sensitive_note'] } as const;
const detailNames = ['members', 'attachments'] as const;
type Detail = typeof detailNames[number];

function form(page: Page) {
  return page.getByRole('form', { name: 'Section A', exact: true });
}

function rowLocator(table: Locator, detail: Detail, lineNo: number) {
  return table.getByTestId(`${detail}-line-${lineNo}`);
}

async function readRows(table: Locator, columns: readonly string[]) {
  const rows = await table.locator('[data-detail-rows] > [data-line]').all();
  const values = await Promise.all(rows.map(async row => {
    const fields = await Promise.all(columns.map(async field => [field, await row.getByTestId(field).inputValue()] as const));
    return { line_no: Number(await row.getAttribute('data-line')), ...Object.fromEntries(fields) };
  }));
  return values.sort((a, b) => a.line_no - b.line_no);
}

async function readValues(page: Page) {
  const target = form(page);
  return {
    has_external_party: await readChoice(target.getByTestId('has_external_party')),
    external_party_name: await target.getByTestId('external_party_name').inputValue(),
    effective_date: await target.getByTestId('calendar-display').textContent() ?? '',
    summary_notes: await target.getByTestId('summary_notes').innerText(),
    supporting_doc: await target.getByTestId('supporting-doc-name').textContent() ?? '',
    details: {
      members: await readRows(target.getByTestId('members'), detailColumns.members),
      attachments: await readRows(target.getByTestId('attachments'), detailColumns.attachments),
    },
  };
}

async function fillDate(target: Locator, value: string | null) {
  await calendarDateValue(target.getByTestId('effective_date'), value, {
    panel: target.getByTestId('calendar-panel'),
    readDisplayed: async () => await target.getByTestId('calendar-display').textContent() ?? '',
    clear: async () => { await (await unique(target.getByTestId('calendar-clear'))).click(); },
    async selectDate(panel, isoDate) {
      await textValue(panel.getByTestId('calendar-month'), isoDate.slice(0, 7));
      await (await unique(panel.getByTestId(`calendar-day-${isoDate}`))).click();
    },
  });
}

async function fillDocument(target: Locator, value: string | null) {
  const input = target.getByTestId('supporting_doc');
  await fileValue(input, value, {
    async verify() {
      // On a reopened draft the saved name can be present without a native FileList.
      if (value === null) await input.dispatchEvent('change');
      await expect(target.getByTestId('supporting-doc-name')).toHaveText(value === null ? '' : basename(value));
    },
  });
}

export const filingSectionAModule = {
  schema: filingSectionASchema,
  dataFile: 'data/demo/filing-section-a.xlsx',
  urlPatterns: ['/filing/*/section/a'],
  fillEffects: { has_external_party: externalPartyFields },
  autoSaveNotice: '切换为 No 会清空整个外部参与方分支。草稿与正式保存均需要点击按钮。',
  open: (page, environment, params) => openFilingPage(page, environment, 'section/a', params),
  async assertReady(page) { await expect(form(page)).toBeVisible(); },
  async fill(page, data, progress) {
    const target = form(page);
    const group = target.getByTestId('has_external_party');
    const { has_external_party, external_party_name, effective_date, summary_notes, supporting_doc } = data.values;
    const write = (field: string, action: () => Promise<void>) => writeField(progress, filingSectionASchema.moduleId, field, action);
    if (has_external_party !== undefined) await write('has_external_party', () => fillChoice(group, has_external_party));
    const allowsDetails = await readChoice(group) === 'YES';
    if (!allowsDetails && externalPartyFields.some(field => data.values[field] != null)) {
      throw new Error('请先将页面上的外部参与方切换为 Yes，再填写展开的字段。');
    }
    if (allowsDetails) {
      if (external_party_name !== undefined) await write('external_party_name', () => textValue(target.getByTestId('external_party_name'), external_party_name));
      if (effective_date !== undefined) await write('effective_date', () => fillDate(target, effective_date));
      if (summary_notes !== undefined) await write('summary_notes', () => richTextValue(target.getByTestId('summary_notes'), summary_notes));
      if (supporting_doc !== undefined) await write('supporting_doc', () => fillDocument(target, supporting_doc));
    }
    for (const detail of detailNames) {
      const table = target.getByTestId(detail);
      for (const { lineNo, values } of data.details?.[detail] ?? []) {
        const row = await ensureDetailRowByKey(table, container => rowLocator(container, detail, lineNo), async () => {
          await textValue(table.getByTestId(`${detail}-new-line`), lineNo);
          await (await unique(table.getByTestId(`${detail}-add`))).click();
        });
        for (const [field, value] of Object.entries(values)) {
          if (value === undefined) continue;
          await writeField(progress, filingSectionASchema.moduleId, field, () => textValue(row.getByTestId(field), value), { detail, lineNo });
        }
      }
    }
  },
  readValues,
  fieldLocator(page, field, lineNo, detail) {
    const target = form(page);
    if (lineNo === undefined) return target.getByTestId(field);
    if (detail !== 'members' && detail !== 'attachments') return undefined;
    return rowLocator(target.getByTestId(detail), detail, lineNo).getByTestId(field);
  },
  readValidationErrors: page => visibleAlerts(form(page)),
  async seed(page, data, progress) {
    assertCaseValid(data, filingSectionASchema, 'seed');
    const { details, ...values } = await readValues(page);
    return updateFiling(page, {
      section: 'section/a', expected: { ...values, ...details, status: 'SAVED' },
      button: form(page).getByRole('button', { name: 'Save section A', exact: true }),
      reference: form(page).getByTestId('submit_ref'),
      read(record) {
        const { submit_ref, role, ...chapter } = (record.sectionA ?? {}) as Record<string, unknown>;
        return { reference: submit_ref, value: chapter, evidence: { sectionA: { ...chapter, submit_ref, role } } };
      },
    }, progress);
  },
} satisfies PageModule<typeof filingSectionASchema>;
