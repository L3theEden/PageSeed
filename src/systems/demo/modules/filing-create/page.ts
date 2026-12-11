import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { textValue, visibleAlerts } from '../../../../core/controls/form.ts';
import { navigate } from '../../../../core/environment.ts';
import type { PageModule } from '../../../../core/module.ts';
import { assertSeedInput } from '../../../../core/workbook.ts';
import { selectCode, writeField } from '../../filing.ts';
import { saveAndReadBack } from '../../receipt.ts';
import { filingCreateSchema } from './schema.ts';

function form(page: Page) {
  return page.getByRole('form', { name: 'Create filing', exact: true });
}

async function readValues(page: Page) {
  const target = form(page);
  return {
    title: await target.getByTestId('title').inputValue(),
    category: await target.getByTestId('category').inputValue(),
    correlation_ref: await target.getByTestId('correlation_ref').inputValue(),
  };
}

export const filingCreateModule = {
  schema: filingCreateSchema,
  dataFile: 'data/demo/filing-create.xlsx',
  urlPatterns: ['/filing/new'],
  autoSaveNotice: '申报主单在点击 Create filing 后才创建。',
  async open(page, environment) {
    await navigate(page, new URL('/filing/new', environment.baseUrl).href, environment);
  },
  async assertReady(page) { await expect(form(page)).toBeVisible(); },
  async fill(page, data, progress) {
    const target = form(page);
    for (const field of ['title', 'correlation_ref'] as const) {
      const value = data.values[field];
      if (value !== undefined) await writeField(progress, filingCreateSchema.moduleId, field, () => textValue(target.getByTestId(field), value));
    }
    const category = data.values.category;
    if (category !== undefined) await writeField(progress, filingCreateSchema.moduleId, 'category', () => selectCode(target.getByTestId('category'), category));
  },
  readValues,
  fieldLocator: (page, field) => form(page).getByTestId(field),
  readValidationErrors: page => visibleAlerts(form(page)),
  async seed(page, data, progress) {
    assertSeedInput(data, filingCreateSchema);
    const { title, category } = await readValues(page);
    const outcome = await saveAndReadBack(page, {
      route: '/filing', collection: '/api/filings',
      button: form(page).getByRole('button', { name: 'Create filing', exact: true }),
      reference: form(page).getByTestId('correlation_ref'),
      expected: { title, category, status: 'DRAFT' },
    }, progress);
    if (outcome.status !== 'created') return outcome;
    const { record, url, recovered } = outcome.evidence as { record: Record<string, unknown>; url: string; recovered: boolean };
    const { id, correlation_ref, status } = record;
    return { ...outcome, evidence: { record: { id, title, category, correlation_ref, status }, url, recovered } };
  },
} satisfies PageModule<typeof filingCreateSchema>;
