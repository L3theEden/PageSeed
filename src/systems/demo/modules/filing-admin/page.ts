import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { switchValue, visibleAlerts } from '../../../../core/controls/form.ts';
import type { PageModule } from '../../../../core/module.ts';
import { assertSeedInput } from '../../../../core/workbook.ts';
import { openFilingPage, updateFiling, writeField } from '../../filing.ts';
import { filingAdminSchema } from './schema.ts';

function form(page: Page) {
  return page.getByRole('form', { name: 'Filing admin', exact: true });
}

async function readValues(page: Page) {
  const target = form(page);
  return { section_a: await target.getByTestId('section_a').isChecked(), section_b: await target.getByTestId('section_b').isChecked() };
}

export const filingAdminModule = {
  schema: filingAdminSchema,
  dataFile: 'data/demo/filing-admin.xlsx',
  urlPatterns: ['/filing/*/admin'],
  autoSaveNotice: '章节开关只在点击 Save sections 后生效。',
  open: (page, environment, params) => openFilingPage(page, environment, 'admin', params),
  async assertReady(page) { await expect(form(page)).toBeVisible(); },
  async fill(page, data, progress) {
    const target = form(page);
    for (const field of ['section_a', 'section_b'] as const) {
      const value = data.values[field];
      if (value !== undefined) await writeField(progress, filingAdminSchema.moduleId, field, () => switchValue(target.getByTestId(field), value));
    }
  },
  readValues,
  fieldLocator: (page, field) => form(page).getByTestId(field),
  readValidationErrors: page => visibleAlerts(form(page)),
  async seed(page, data, progress) {
    assertSeedInput(data, filingAdminSchema);
    const { section_a, section_b } = await readValues(page);
    const expected = [...(section_a ? ['a'] : []), ...(section_b ? ['b'] : [])];
    return updateFiling(page, {
      section: 'admin', expected,
      button: form(page).getByRole('button', { name: 'Save sections', exact: true }),
      reference: form(page).getByTestId('submit_ref'),
      read(record) {
        const admin = record.admin as { submit_ref: string; role: string } | null;
        return { reference: admin?.submit_ref, value: record.enabledSections, evidence: { enabledSections: record.enabledSections, admin } };
      },
    }, progress);
  },
} satisfies PageModule<typeof filingAdminSchema>;
