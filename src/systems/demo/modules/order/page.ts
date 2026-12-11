import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { dialogControl, ensureDetailRow, removeDetailRow, textValue, unique, visibleAlerts } from '../../../../core/controls/form.ts';
import { navigate } from '../../../../core/environment.ts';
import type { Environment, PageModule, Progress } from '../../../../core/module.ts';
import { assertSeedInput } from '../../../../core/workbook.ts';
import type { TypedWorkbookCase } from '../../../../core/workbook.ts';
import { saveAndReadBack } from '../../receipt.ts';
import { orderSchema } from './schema.ts';

type OrderCase = TypedWorkbookCase<typeof orderSchema>;

function form(page: Page) {
  return page.getByRole('form', { name: 'New order', exact: true });
}

function detailLine(parent: Locator, lineNo: number) {
  return parent.getByTestId('order-items').getByTestId(`line-${lineNo}`);
}

export function removeOrderLine(page: Page, lineNo: number) {
  return removeDetailRow(detailLine(form(page), lineNo), 'Remove item');
}

function lineForm(parent: Locator, lineNo: number) {
  return ensureDetailRow(detailLine(parent, lineNo), async () => {
    await (await unique(parent.getByRole('button', { name: 'Add item', exact: true }))).click();
    const insert = await dialogControl(parent, 'Add item');
    await textValue(insert.getByRole('spinbutton', { name: 'Line number', exact: true }), lineNo);
    await (await unique(insert.getByRole('button', { name: 'Insert line', exact: true }))).click();
    await expect(insert).toBeHidden();
  });
}

async function fillOrder(page: Page, data: OrderCase, progress: Progress) {
  const order = form(page);
  for (const key of ['request_code', 'needed_on', 'instructions'] as const) {
    const value = data.values[key];
    if (value === undefined) continue;
    progress(`order.fill.${key}`, undefined, { field: key, stage: 'started' });
    await textValue(order.getByTestId(key), value);
    progress(`order.fill.${key}`, undefined, { field: key, stage: 'verified' });
  }
  if (data.values.priority !== undefined) {
    progress('order.fill.priority', undefined, { field: 'priority', stage: 'started' });
    const select = await unique(order.getByTestId('priority'));
    await select.selectOption(data.values.priority);
    await expect(select).toHaveValue(data.values.priority);
    progress('order.fill.priority', undefined, { field: 'priority', stage: 'verified' });
  }
  for (const item of data.items ?? []) {
    progress('order.fill.item', { lineNo: item.lineNo, source: item.source });
    const line = await lineForm(order, item.lineNo);
    for (const key of ['sku', 'quantity'] as const) {
      const value = item.values[key];
      if (value === undefined) continue;
      progress('order.fill.itemField', undefined, { field: key, lineNo: item.lineNo, stage: 'started' });
      await textValue(line.getByTestId(key), value);
      progress('order.fill.itemField', undefined, { field: key, lineNo: item.lineNo, stage: 'verified' });
    }
  }
}

async function readOrder(page: Page) {
  const order = form(page);
  const lines = order.locator('[data-order-line]');
  const items = await Promise.all((await lines.all()).map(async line => {
    const quantity = await line.getByTestId('quantity').inputValue();
    return {
      line_no: Number(await line.getAttribute('data-order-line')),
      sku: await line.getByTestId('sku').inputValue(),
      quantity: quantity === '' ? null : Number(quantity),
    };
  }));
  return {
    request_code: await order.getByTestId('request_code').inputValue(),
    priority: await order.getByTestId('priority').inputValue(),
    needed_on: await order.getByTestId('needed_on').inputValue(),
    instructions: await order.getByTestId('instructions').inputValue(),
    items: items.sort((a, b) => a.line_no - b.line_no),
  };
}

export const orderModule = {
  schema: orderSchema,
  dataFile: 'data/demo/order.xlsx',
  urlPatterns: ['/order/new'],
  autoSaveNotice: '订单在点击 Save order 后才写入。明细按行号更新，原有其他行保持原位。',
  async open(page: Page, environment: Environment, params?: Readonly<Record<string, string>>) {
    const url = new URL('/order/new', environment.baseUrl);
    if (params?.request_code !== undefined) url.searchParams.set('request_code', params.request_code);
    await navigate(page, url.href, environment);
  },
  async assertReady(page) {
    await expect(form(page)).toBeVisible();
  },
  fill: fillOrder,
  readValues: readOrder,
  fieldLocator: (page, field, lineNo) => (lineNo === undefined ? form(page) : detailLine(form(page), lineNo)).getByTestId(field),
  readValidationErrors: page => visibleAlerts(form(page)),
  async seed(page, data, progress) {
    assertSeedInput(data, orderSchema);
    if (!data.items?.length) throw new Error('订单 Seed 需要至少一条工作簿明细');
    return saveAndReadBack(page, {
      route: '/order', collection: '/api/orders',
      button: form(page).getByRole('button', { name: 'Save order', exact: true }),
      reference: form(page).getByTestId('correlation_ref'),
      expected: { ...await readOrder(page), status: 'REQUESTED' },
    }, progress);
  },
} satisfies PageModule<typeof orderSchema>;
