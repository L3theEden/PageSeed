import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Locator, Page } from '@playwright/test';
import type { Progress, SeedOutcome } from '../../core/module.ts';

interface ReceiptOptions {
  route: string;
  collection: string;
  button: Locator;
  reference: Locator;
  expected: Record<string, unknown>;
  timeout?: number;
}

export async function saveAndReadBack(page: Page, options: ReceiptOptions, progress: Progress): Promise<SeedOutcome> {
  const ref = randomUUID();
  const timeout = options.timeout ?? 7000;
  const { route, collection, button } = options;
  const submitUrl = new URL(route, page.url()).href;
  const lookup = new URL(collection, page.url());
  lookup.searchParams.set('correlation_ref', ref);
  await options.reference.fill(ref);
  progress('submit.correlation', { lookup: lookup.href, submittedValues: options.expected });

  async function findRecord(recovered: boolean): Promise<SeedOutcome> {
    const search = await page.request.get(lookup.href, { timeout: 3000 });
    const matches = search.ok() ? (await search.json()).records : [];
    const id = Array.isArray(matches) && matches.length === 1 ? matches[0]?.id : undefined;
    if (typeof id !== 'string' || !id) throw new Error('关联号未查到唯一业务记录');
    const url = new URL(`${collection}/${encodeURIComponent(id)}`, lookup).href;
    const response = await page.request.get(url, { timeout: 3000 });
    const record = response.ok() ? await response.json() : undefined;
    const expected = { ...options.expected, id, correlation_ref: ref };
    if (!record || Object.entries(expected).some(([key, value]) => !isDeepStrictEqual(record[key], value))) {
      throw new Error('业务记录读回值与提交不符');
    }
    return { status: 'created', businessId: id, evidence: { record, url, recovered } };
  }

  try {
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url() === submitUrl && res.request().method() === 'POST', { timeout }),
      button.click({ timeout }),
    ]);
    if (response.status() === 422) {
      const body = await response.json();
      return { status: 'rejected', reason: String(body.error) };
    }
    if (response.status() !== 201) throw new Error(`保存回执 HTTP ${response.status()}`);
    return await findRecord(false);
  } catch (error) {
    progress('submit.reconcile', { lookup: lookup.href });
    try {
      return await findRecord(true);
    } catch {
      return { status: 'unknown', reason: error instanceof Error ? error.message : String(error), lookup: lookup.href };
    }
  }
}
