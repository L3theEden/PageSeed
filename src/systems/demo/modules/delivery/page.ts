import { expect, type Locator, type Page } from '@playwright/test';
import type { PageModule, Progress } from '../../../../core/module.ts';
import type { WorkbookCase } from '../../../../core/workbook.ts';
import { deliveryCities, deliverySchema } from './schema.ts';

const timeout = 4_000;
type DeliveryField = keyof typeof deliverySchema.fields;
type LocationField = 'country' | 'city';

function sourceError(data: WorkbookCase, field: DeliveryField, message: string): Error {
  const { file, sheet, row } = data.source;
  return new Error(`${file} / ${sheet} / row ${row} / ${field} / ${data.caseId}: ${message}`);
}

function fieldValue(data: WorkbookCase, field: DeliveryField): string | null | undefined {
  const value = data.values[field];
  if (value == null || typeof value === 'string') return value;
  throw sourceError(data, field, '配送字段应为文本');
}

function deliveryForm(page: Page): Locator {
  return page.getByRole('form', { name: 'New delivery', exact: true });
}

function locationControl(form: Locator, field: LocationField): Locator {
  const testId = field === 'city' ? 'delivery-city' : field;
  return form.getByTestId(testId).and(form.getByRole('combobox'));
}

async function selectedCode(control: Locator): Promise<string | null> {
  await expect(control).toHaveAttribute('data-value', /^(?:[A-Z]+)?$/, { timeout });
  return (await control.getAttribute('data-value', { timeout })) || null;
}

async function selectLocation(form: Locator, field: LocationField, code: string | null): Promise<void> {
  const control = locationControl(form, field);
  await control.click({ timeout });
  const options = form.getByTestId(`${field}-options`);
  const option = options.getByRole('option').and(options.getByTestId(`${field}-${code ?? 'clear'}`));
  await option.click({ timeout });
  await expect(control).toHaveAttribute('data-value', code ?? '', { timeout });
}

async function fillDelivery(page: Page, data: WorkbookCase, progress: Progress): Promise<void> {
  const form = deliveryForm(page);
  const country = fieldValue(data, 'country');
  const city = fieldValue(data, 'city');

  if (country !== undefined || city !== undefined) {
    progress('delivery.fill.location');
    const countryBefore = await selectedCode(locationControl(form, 'country'));
    const cityControl = locationControl(form, 'city');
    const cityBefore = await selectedCode(cityControl);
    const desiredCountry = country === undefined ? countryBefore : country;

    if (desiredCountry !== null && !deliveryCities.has(desiredCountry)) {
      throw sourceError(data, 'country', `未知国家代码 ${desiredCountry}`);
    }
    if (typeof city === 'string') {
      if (desiredCountry === null) throw sourceError(data, 'city', '请先在页面选择国家或在工作簿提供 country');
      if (!deliveryCities.get(desiredCountry)?.includes(city)) {
        throw sourceError(data, 'city', `城市 ${city} 不属于国家 ${desiredCountry}`);
      }
    }

    let currentCity = cityBefore;
    if (country !== undefined && country !== countryBefore) {
      await selectLocation(form, 'country', country);
      await expect(cityControl).toHaveAttribute('data-value', '', { timeout });
      currentCity = await selectedCode(cityControl);
      progress('delivery.fill.country-cascade', {
        country: { before: countryBefore, after: country },
        city: { before: cityBefore, after: currentCity },
        cityProvided: city !== undefined,
      });
      if (country !== null && cityBefore !== null && city === undefined) {
        throw sourceError(data, 'city', '国家变更后页面已清空原城市。请提供该国家的城市，或显式清空以保留草稿');
      }
    }
    if (city !== undefined && city !== currentCity) {
      await selectLocation(form, 'city', city);
    }
  }

  for (const field of ['profile_id', 'scheduled_at', 'instructions'] as const) {
    const input = fieldValue(data, field);
    if (input === undefined) continue;
    const entered = input ?? '';
    progress(`delivery.fill.${field}`, { value: entered });
    const control = form.getByTestId(field);
    await control.fill(entered, { timeout });
    await expect(control).toHaveValue(entered, { timeout });
  }
}

export const deliveryModule: PageModule = {
  schema: deliverySchema,
  autoSaveNotice: '本地配送页仅在点击 Save delivery 后写入，国家切换会清空当前城市。',
  async open(page, environment) {
    await page.goto(new URL('/delivery/new', environment.baseUrl).href);
    await expect(deliveryForm(page)).toBeVisible({ timeout });
  },
  fill: fillDelivery,
};

export async function submitDelivery(page: Page, data: WorkbookCase, progress: Progress): Promise<string> {
  progress('delivery.submit', { profile_id: data.values.profile_id, scheduled_at: data.values.scheduled_at });
  const button = deliveryForm(page).getByRole('button', { name: 'Save delivery', exact: true });
  await expect(button).toBeEnabled({ timeout });
  const submissionUrl = new URL('/delivery', page.url()).href;
  const [receipt] = await Promise.all([
    page.waitForResponse((response) =>
      response.request().method() === 'POST' && response.url() === submissionUrl, { timeout }),
    button.click({ timeout }),
  ]).catch((cause: unknown) => {
    throw new Error('配送提交回执未知，先按档案 ID 和预约时间核对。', { cause });
  });
  if (receipt.status() >= 400 && receipt.status() < 500) {
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible({ timeout });
    throw new Error(`配送提交被拒绝（HTTP ${receipt.status()}） ${await alert.innerText()}`);
  }
  if (receipt.status() !== 201) throw new Error(`配送提交结果未知（HTTP ${receipt.status()}）`);
  progress('delivery.read-result', { httpStatus: receipt.status() });
  const detail = await readDelivery(page).catch((cause: unknown) => {
    throw new Error('服务端已接受配送，详情读取失败。先按档案 ID 和预约时间核对。', { cause });
  });
  await expect(page).toHaveURL(new URL(`/delivery/${encodeURIComponent(detail.id)}`, submissionUrl).href, { timeout });
  return detail.id;
}

export async function readDelivery(page: Page) {
  await expect(page.getByRole('heading', { name: 'Delivery details', exact: true })).toBeVisible({ timeout });
  const [id, profile_id, country, city, scheduled_at, instructions, status] = await Promise.all([
    page.getByTestId('delivery-id').innerText({ timeout }),
    page.getByTestId('delivery-profile-id').innerText({ timeout }),
    page.getByTestId('delivery-country-value').innerText({ timeout }),
    page.getByTestId('delivery-city-value').innerText({ timeout }),
    page.getByTestId('delivery-scheduled-at').innerText({ timeout }),
    page.getByTestId('delivery-instructions').innerText({ timeout }),
    page.getByTestId('delivery-status').innerText({ timeout }),
  ]);
  return { id, profile_id, country, city, scheduled_at, instructions, status };
}
