import { expect, test } from '@playwright/test';
import { loadWorkbook, selectCase } from '../src/core/workbook.ts';
import { deliveryModule } from '../src/systems/demo/modules/delivery/page.ts';

const workbook = 'data/demo/delivery.xlsx';

function environment(baseURL: string | undefined) {
  if (!baseURL) throw new Error('测试缺少 baseURL 配置');
  return { baseUrl: baseURL, timeZone: 'Asia/Shanghai', manualLogin: false };
}

test('配送模块可独立填写两条 Excel 样例并等待联动选项', async ({ page, baseURL }, testInfo) => {
  const cases = await loadWorkbook(workbook, deliveryModule.schema);
  const expected = [
    { caseId: 'DELIVERY_001', profile: '000001', country: 'CA', city: 'TOR', time: '2026-12-10T01:30:00.000Z' },
    { caseId: 'DELIVERY_002', profile: '000002', country: 'US', city: 'SEA', time: '2026-12-11T23:00:00.000Z' },
  ];
  for (const sample of expected) {
    const data = selectCase(cases, sample.caseId);
    const steps: { step: string; detail?: unknown }[] = [];
    await test.step(sample.caseId, async () => {
      try {
        await deliveryModule.open(page, environment(baseURL));
        await deliveryModule.fill(page, data, (step, detail) => steps.push({ step, detail }));
        await expect(page.getByLabel('Profile ID', { exact: true })).toHaveValue(sample.profile);
        await expect(page.getByRole('combobox', { name: 'Country', exact: true })).toHaveAttribute('data-value', sample.country);
        await expect(page.getByRole('combobox', { name: 'City', exact: true })).toHaveAttribute('data-value', sample.city);
        await expect(page.getByTestId('scheduled_at')).toHaveValue(sample.time);
        await expect(page).toHaveURL(/\/delivery\/new$/);
      } finally {
        await testInfo.attach(data.caseId, {
          body: JSON.stringify({ data, steps }, null, 2),
          contentType: 'application/json',
        });
      }
    });
  }
});

test('国家变更造成旧城市清空时报告联动，缺失替代城市则停止', async ({ page, baseURL }) => {
  const data = selectCase(await loadWorkbook(workbook, deliveryModule.schema), 'DELIVERY_COUNTRY_ONLY');
  const changes: unknown[] = [];
  await deliveryModule.open(page, environment(baseURL));
  const schedule = await page.getByTestId('scheduled_at').inputValue();
  await expect(page.getByRole('combobox', { name: 'City', exact: true })).toHaveAttribute('data-value', 'NYC');
  await expect(deliveryModule.fill(page, data, (step, detail) => {
    if (step === 'delivery.fill.country-cascade') changes.push(detail);
  })).rejects.toThrow(/data.*row.*city.*DELIVERY_COUNTRY_ONLY.*页面已清空原城市/);
  expect(changes).toEqual([{
    country: { before: 'US', after: 'CA' },
    city: { before: 'NYC', after: null },
    cityProvided: false,
  }]);
  await expect(page.getByRole('combobox', { name: 'City', exact: true })).toHaveAttribute('data-value', '');
  await expect(page.getByTestId('instructions')).toHaveValue('Keep delivery instructions');
  await expect(page.getByTestId('scheduled_at')).toHaveValue(schedule);
});
