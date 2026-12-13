import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { PageModule, Progress, SeedOutcome } from '../../../../core/module.ts';
import { assertSeedInput } from '../../../../core/workbook.ts';
import type { TypedWorkbookCase } from '../../../../core/workbook.ts';
import { navigate } from '../../../../core/environment.ts';
import { saveAndReadBack } from '../../receipt.ts';
import { textValue, visibleAlerts } from '../../../../core/controls/form.ts';
import { profileSchema } from './schema.ts';

type ProfileCase = TypedWorkbookCase<typeof profileSchema>;

const fields = Object.keys(profileSchema.fields) as (keyof typeof profileSchema.fields)[];

async function fillProfile(page: Page, input: ProfileCase, progress: Progress) {
  for (const field of fields) {
    const value = input.values[field];
    if (value === undefined) continue;
    const step = `profile.fill.${field}`;
    progress(step, undefined, { field, stage: 'started' });
    const control = page.getByTestId(field);
    if (field === 'active') {
      if (typeof value !== 'boolean') throw new Error('active 为二态复选框，清空请填写 FALSE');
      await control.setChecked(value);
      await expect(control).toHaveJSProperty('checked', value);
    } else {
      await textValue(control, value === null ? null : String(value));
    }
    progress(step, undefined, { field, stage: 'verified' });
  }
}

async function readProfileForm(page: Page) {
  const allowance = await page.getByTestId('allowance').inputValue();
  return {
    employee_code: await page.getByTestId('employee_code').inputValue(),
    display_name: await page.getByTestId('display_name').inputValue(),
    start_date: await page.getByTestId('start_date').inputValue(),
    allowance: allowance === '' ? null : Number(allowance),
    active: await page.getByTestId('active').isChecked(),
    note: await page.getByTestId('note').inputValue(),
  };
}

export async function submitProfile(
  page: Page, data: ProfileCase, progress: Progress, receiptTimeout?: number,
): Promise<SeedOutcome> {
  assertSeedInput(data, profileSchema);
  const form = await readProfileForm(page);
  return saveAndReadBack(page, {
    route: '/profile', collection: '/api/profiles',
    button: page.getByRole('button', { name: 'Save profile', exact: true }),
    reference: page.getByTestId('correlation_ref'),
    expected: { ...form, status: form.active ? 'ACTIVE' : 'INACTIVE' }, timeout: receiptTimeout,
  }, progress);
}

export const profileModule = {
  schema: profileSchema,
  dataFile: 'data/demo/profile.xlsx',
  urlPatterns: ['/profile/new', '/profile/new#/profile/new'],
  autoSaveNotice: '创建表单仅在点击 Save profile 后写入。',
  async open(page, environment) {
    await navigate(page, new URL('/profile/new', environment.baseUrl).href, environment);
  },
  async assertReady(page) {
    await expect(page.getByRole('heading', { name: 'Profile', exact: true })).toBeVisible();
  },
  fill: fillProfile,
  readValues: readProfileForm,
  fieldLocator: (page, field) => page.getByRole('form', { name: 'Profile', exact: true }).getByTestId(field),
  readValidationErrors: page => visibleAlerts(page.getByRole('form', { name: 'Profile', exact: true })),
  seed: submitProfile,
} satisfies PageModule<typeof profileSchema>;
