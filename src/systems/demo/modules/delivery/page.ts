import { expect, type Locator, type Page } from '@playwright/test';
import type { PageModule, Progress, SeedOutcome } from '../../../../core/module.ts';
import { assertSeedInput } from '../../../../core/workbook.ts';
import type { TypedWorkbookCase } from '../../../../core/workbook.ts';
import { navigate } from '../../../../core/environment.ts';
import { chooseAsync, clearedValue, textValue, visibleAlerts } from '../../../../core/controls/form.ts';
import { saveAndReadBack } from '../../receipt.ts';
import { deliveryCities, deliverySchema } from './schema.ts';

const timeout = 4_000;
type DeliveryField = keyof typeof deliverySchema.fields;
type DeliveryCase = TypedWorkbookCase<typeof deliverySchema>;
type LocationField = 'country' | 'city';

function sourceError(data: DeliveryCase, field: DeliveryField, message: string): Error {
  const { file, sheet, row } = data.source;
  return new Error(`${file} / ${sheet} / row ${row} / ${field} / ${data.caseId}: ${message}`);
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
  const options = form.getByTestId(`${field}-options`);
  const option = options.getByRole('option').and(options.getByTestId(`${field}-${code ?? 'clear'}`));
  await chooseAsync(control, option, code ?? '', timeout);
}

async function fillDelivery(page: Page, data: DeliveryCase, progress: Progress): Promise<void> {
  const form = deliveryForm(page);
  const country = data.values.country;
  const city = data.values.city;

  if (country !== undefined || city !== undefined) {
    if (country !== undefined) progress('delivery.fill.location', undefined, { field: 'country', stage: 'started' });
    else progress('delivery.fill.location', undefined, { field: 'city', stage: 'started' });
    const countryBefore = await selectedCode(locationControl(form, 'country'));
    const cityControl = locationControl(form, 'city');
    const cityBefore = await selectedCode(cityControl);
    const desiredCountry = country === undefined ? countryBefore : country;

    if (desiredCountry !== null && !deliveryCities.has(desiredCountry)) {
      throw sourceError(data, 'country', `未知国家代码 ${desiredCountry}`);
    }
    if (typeof city === 'string') {
      if (desiredCountry === null || !deliveryCities.get(desiredCountry)?.includes(city)) {
        progress('delivery.fill.city', undefined, { field: 'city', stage: 'started' });
        throw sourceError(data, 'city', desiredCountry === null ? '请先在页面选择国家或在工作簿提供 country' :
          `城市 ${city} 不属于国家 ${desiredCountry}`);
      }
    }

    let currentCity = cityBefore;
    if (country !== undefined && country !== countryBefore) {
      await selectLocation(form, 'country', country);
      currentCity = await clearedValue(cityControl, timeout);
      progress('delivery.fill.country-cascade', {
        country: { before: countryBefore, after: country },
        city: { before: cityBefore, after: currentCity },
        cityProvided: city !== undefined,
      }, { field: 'country', stage: 'verified' });
      if (country !== null && cityBefore !== null && city === undefined) {
        progress('delivery.fill.city', undefined, { field: 'city', stage: 'started' });
        throw sourceError(data, 'city', '国家变更后页面已清空原城市。请提供该国家的城市，或显式清空以保留草稿');
      }
    } else if (country !== undefined) {
      progress('delivery.fill.country', undefined, { field: 'country', stage: 'verified' });
    }
    if (city !== undefined) {
      progress('delivery.fill.city', undefined, { field: 'city', stage: 'started' });
      if (city !== currentCity) await selectLocation(form, 'city', city);
      progress('delivery.fill.city', undefined, { field: 'city', stage: 'verified' });
    }
  }

  for (const field of ['profile_id', 'scheduled_at', 'instructions'] as const) {
    const input = data.values[field];
    if (input === undefined) continue;
    const entered = input ?? '';
    const step = `delivery.fill.${field}`;
    progress(step, undefined, { field, stage: 'started' });
    const control = form.getByTestId(field);
    await textValue(control, entered, timeout);
    progress(step, undefined, { field, stage: 'verified' });
  }
}

async function readDeliveryForm(page: Page) {
  const form = deliveryForm(page);
  return {
    country: await selectedCode(locationControl(form, 'country')),
    city: await selectedCode(locationControl(form, 'city')),
    profile_id: await form.getByTestId('profile_id').inputValue(),
    scheduled_at: await form.getByTestId('scheduled_at').inputValue(),
    instructions: await form.getByTestId('instructions').inputValue(),
  };
}

async function seedDelivery(page: Page, data: DeliveryCase, progress: Progress): Promise<SeedOutcome> {
  assertSeedInput(data, deliverySchema);
  const form = deliveryForm(page);
  const expected = await readDeliveryForm(page);
  return saveAndReadBack(page, {
    route: '/delivery', collection: '/api/deliveries',
    button: form.getByRole('button', { name: 'Save delivery', exact: true }),
    reference: form.getByTestId('correlation_ref'), expected: { ...expected, status: 'SCHEDULED' },
  }, progress);
}

export const deliveryModule = {
  schema: deliverySchema,
  dataFile: 'data/demo/delivery.xlsx',
  urlPatterns: ['/delivery/new'],
  fillEffects: { country: ['city'] },
  autoSaveNotice: '本地配送页仅在点击 Save delivery 后写入，国家切换会清空当前城市。',
  async open(page, environment) {
    await navigate(page, new URL('/delivery/new', environment.baseUrl).href, environment);
  },
  async assertReady(page) {
    await expect(deliveryForm(page)).toBeVisible({ timeout });
  },
  fill: fillDelivery,
  readValues: readDeliveryForm,
  fieldLocator: (page, field) => field === 'city' || field === 'country' ?
    locationControl(deliveryForm(page), field) : deliveryForm(page).getByTestId(field),
  readValidationErrors: page => visibleAlerts(deliveryForm(page)),
  seed: seedDelivery,
} satisfies PageModule<typeof deliverySchema>;

export async function submitDelivery(page: Page, data: DeliveryCase, progress: Progress): Promise<string> {
  const result = await seedDelivery(page, data, progress);
  if (result.status !== 'created') throw new Error(result.reason);
  await expect(page.getByTestId('delivery-id')).toHaveText(result.businessId, { timeout });
  return result.businessId;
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
