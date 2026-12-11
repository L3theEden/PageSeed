import { expect, test } from '@playwright/test';
import { orderModule, removeOrderLine } from '../src/systems/demo/modules/order/page.ts';
import { loadWorkbook, selectCase } from '../src/core/workbook.ts';

async function samples() {
  return loadWorkbook('data/demo/order.xlsx', orderModule.schema, {
    timeZone: 'Asia/Shanghai', now: new Date('2026-12-09T17:00:00Z'), runId: 'order-check',
  });
}

test('订单填写动态明细，保留其他行并读回复合业务记录', async ({ page, baseURL }) => {
  const environment = { baseUrl: baseURL!, timeZone: 'Asia/Shanghai', manualLogin: false };
  const [first] = await samples();
  const data = first!;
  await orderModule.open(page, environment, { request_code: 'EXISTING' });
  await orderModule.assertReady(page);
  await expect(page.getByTestId('request_code')).toHaveValue('EXISTING');

  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByRole('spinbutton', { name: 'Line number' }).fill('2');
  await page.getByRole('button', { name: 'Insert line' }).click();
  const manualLine = page.getByTestId('line-2');
  await manualLine.getByTestId('sku').fill('000999');
  await manualLine.getByTestId('quantity').fill('3');
  await orderModule.fill(page, data, () => {});
  await expect(manualLine.getByTestId('sku')).toHaveValue('000999');
  await expect(page.getByTestId('priority')).toHaveValue('URGENT');
  await expect(page.getByTestId('needed_on')).toHaveValue('2026-12-13');
  await expect(page.locator('[data-order-line]')).toHaveCount(3);
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByRole('button', { name: 'Insert line' }).click();
  await expect(page.getByTestId('line-4')).toBeVisible();
  await removeOrderLine(page, 4);
  await expect(manualLine.getByTestId('sku')).toHaveValue('000999');
  const outcome = await orderModule.seed(page, data, () => {});
  expect(outcome).toMatchObject({ status: 'created', evidence: { record: {
    request_code: 'REQ-order-check', priority: 'URGENT', status: 'REQUESTED',
    items: [
      { line_no: 1, sku: '000125', quantity: 1 }, { line_no: 2, sku: '000999', quantity: 3 },
      { line_no: 3, sku: '000378', quantity: 2 },
    ],
  } } });
  if (outcome.status !== 'created') throw new Error('预期已创建订单');
  await expect(page.getByTestId('order-id')).toHaveText(outcome.businessId);
  await page.reload();
  await expect(page.getByTestId('order-items')).toHaveText('1: 000125 × 1 · 2: 000999 × 3 · 3: 000378 × 2');
});

test('结构有效的业务负向数量由订单页面和服务器拒绝', async ({ page, baseURL }) => {
  const rows = await samples();
  expect(rows.map(row => row.caseId)).toEqual(['ORDER_001', 'ORDER_002']);
  const input = selectCase(rows, 'ORDER_002');
  const negative = { ...input, items: input.items!.map(item => ({ ...item, values: { ...item.values, quantity: 0 } })) };
  await orderModule.open(page, { baseUrl: baseURL!, timeZone: 'Asia/Shanghai', manualLogin: false });
  await orderModule.fill(page, negative, () => {});
  const outcome = await orderModule.seed(page, negative, () => {});
  expect(outcome).toMatchObject({ status: 'rejected', reason: expect.stringContaining('quantity between 1 and 999') });
  await expect(page.getByRole('alert')).toHaveText('Each order line needs a unique line number, SKU and quantity between 1 and 999.');
});
