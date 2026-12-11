import { expect, test } from '@playwright/test';
import { loadWorkbook, selectCase } from '../src/core/workbook.ts';
import { profileModule } from '../src/systems/demo/modules/profile/page.ts';

const source = 'data/demo/profile.xlsx';

test('档案的独立局部填写保留跳过字段，应用 0、false 和显式清空', async ({ page, baseURL }) => {
  const rows = await loadWorkbook(source, profileModule.schema);
  const env = { baseUrl: baseURL!, timeZone: 'Asia/Shanghai', manualLogin: false };
  const posts: string[] = [];
  page.on('request', request => { if (request.method() === 'POST') posts.push(request.url()); });

  await profileModule.open(page, env);
  await profileModule.fill(page, selectCase(rows, 'PROFILE_001'), () => {});
  await expect(page.getByTestId('employee_code')).toHaveValue('000271');
  await expect(page.getByTestId('start_date')).toHaveValue('2026-12-10');
  await expect(page.getByTestId('allowance')).toHaveValue('0');
  await expect(page.getByTestId('active')).not.toBeChecked();
  await expect(page.getByTestId('note')).toHaveValue('');

  await profileModule.open(page, env);
  await profileModule.fill(page, selectCase(rows, 'PROFILE_002'), () => {});
  await expect(page.getByTestId('employee_code')).toHaveValue('000528');
  await expect(page.getByTestId('note')).toHaveValue('Keep this note');
  expect(posts).toEqual([]);
});

test('档案将两种清空标记转义作为字面文本填写', async ({ page, baseURL }) => {
  const rows = await loadWorkbook(source, profileModule.schema);
  await profileModule.open(page, { baseUrl: baseURL!, timeZone: 'Asia/Shanghai', manualLogin: false });
  for (const [caseId, expected] of [['PROFILE_LITERAL', '__CLEAR__'], ['PROFILE_LITERAL_SLASH', '\\__CLEAR__']] as const) {
    await profileModule.fill(page, selectCase(rows, caseId), () => {});
    await expect(page.getByTestId('note')).toHaveValue(expected);
    await expect(page.getByTestId('employee_code')).toHaveValue('000000');
  }
});
