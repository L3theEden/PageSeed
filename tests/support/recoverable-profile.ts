import type { Page } from '@playwright/test';
import { openCheckpoint, verifyReadback, type PageModule, type SeedOutcome } from '../../src/core/index.ts';
import { profileModule } from '../../src/systems/demo/modules/profile/page.ts';

const unresolved: SeedOutcome = { status: 'unknown', reason: '未能确认唯一记录或原始回执', lookup: '仅按本机检查点查询原档案' };

// Local test adapter. Its allowed requests, correlation key and acceptance rules belong to this form only.
export function recoverableProfile(directory: string): PageModule {
  const submits = new WeakMap<Page, () => Promise<SeedOutcome>>();
  const schema = { ...profileModule.schema, fields: {
    ...profileModule.schema.fields, display_name: { ...profileModule.schema.fields.display_name, sensitive: true },
  } };
  return {
    ...profileModule, schema,
    async prepareSeed(input, ctx) {
      const origin = new URL(ctx.environment.baseUrl);
      if (origin.hostname !== '127.0.0.1' || origin.protocol !== 'http:' || ctx.environment.role !== 'local') {
        throw new Error('仅允许回环靶场和本地演示角色');
      }
      const checkpoint = await openCheckpoint({
        directory, templateVersion: schema.version, dryRun: ctx.dryRun,
        target: { system: ctx.system, module: schema.moduleId, environment: ctx.environmentName + '/' + origin.origin,
          identity: ctx.environment.role, businessKey: String(input.values.employee_code), actions: ['create'], limit: 1 },
        basis: { runId: ctx.runId, now: ctx.now.toISOString(), timeZone: ctx.environment.timeZone },
        resolve: async basis => ({ data: await ctx.restoreInput(basis) }),
      });
      const { values } = checkpoint.data;
      const reference = checkpoint.reference;
      const expected = { ...values, note: values.note ?? '', correlation_ref: reference,
        status: values.active ? 'ACTIVE' : 'INACTIVE' };
      const endpoint = (path: string) => new URL(path, origin).href;
      const verifySession = async (page: Page) => {
        if ((await page.context().cookies(origin.href)).length) throw new Error('模拟会话已变化');
      };
      // Only these two explicitly read-only sources are used to decide recovery.
      async function reconcile(page: Page): Promise<SeedOutcome | undefined> {
        try {
          await verifySession(page);
          const read = async (path: string) => {
            const response = await page.request.get(endpoint(path), { maxRedirects: 0, maxRetries: 0, timeout: 2000 });
            if (!response.ok()) throw new Error('查询失败');
            const payload = await response.json();
            await verifySession(page);
            return payload;
          };
          const { records } = await read('/api/profiles?correlation_ref=' + encodeURIComponent(reference));
          if (!Array.isArray(records)) return unresolved;
          const stage = checkpoint.stage!;
          if (stage.state === 'ready') return records.length === 0 ? undefined : unresolved;
          const id = records[0]?.id;
          if (records.length !== 1 || !/^P-\d+$/.test(id) || stage.businessId && id !== stage.businessId) return unresolved;
          const persisted = await read('/api/profiles/' + id);
          if (persisted.id !== id || persisted.correlation_ref !== reference ||
              persisted.employee_code !== values.employee_code) return unresolved;
          const evidence = verifyReadback(Object.entries(expected).map(([field, value]) => ({
            field, basis: 'workbook', source: 'persisted', applicability: 'applicable', expected: value, actual: persisted[field],
          })));
          const verified = evidence.status === 'PASS';
          if (verified) await checkpoint.confirm('create', id, evidence);
          return { status: 'created', businessId: id, verified, evidence };
        } catch { return unresolved; }
      }
      return {
        isolated: true, dispose: checkpoint.dispose,
        async beforeOpen(page) {
          const prior = await reconcile(page);
          if (prior) return prior;
          const receipt = Promise.withResolvers<'read' | 'unknown'>();
          let armed = false;
          const path = endpoint('/profile');
          const body = { ...values, note: values.note ?? '', allowance: String(values.allowance), correlation_ref: reference };
          await page.context().route('**/*', async route => {
            const request = route.request();
            const url = request.url();
            if (request.method() === 'GET' && ['/profile/new', '/demo.js', '/demo.css'].some(p => endpoint(p) === url)) {
              const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
              if (response.ok()) return route.fulfill({ response });
              return route.abort();
            }
            if (!armed || request.method() !== 'POST' || path !== url || page.url() !== endpoint('/profile/new')) {
              return route.abort();
            }
            armed = false;
            try {
              await verifySession(page);
              const response = await checkpoint.send('create', { url: path, body }, { url, body: request.postDataJSON() },
                () => route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 1500 }));
              if (response.status() !== 201) throw new Error('回执待核实');
              const { id } = await response.json();
              if (typeof id !== 'string' || !/^P-\d+$/.test(id)) throw new Error('编号待核实');
              await checkpoint.receipt('create', id);
              await route.fulfill({ response });
              receipt.resolve('read');
            } catch {
              await route.abort().catch(() => {});
              receipt.resolve('unknown');
            }
          });
          submits.set(page, async () => {
            await page.getByTestId('correlation_ref').fill(reference);
            armed = true;
            await page.getByRole('button', { name: 'Save profile' }).click();
            const result = await Promise.race([receipt.promise, page.waitForTimeout(3000).then(() => 'unknown')]);
            if (result !== 'read') return unresolved;
            return await reconcile(page) ?? unresolved;
          });
          return undefined;
        },
        beforeSubmit: verifySession,
      };
    },
    async seed(page) { return submits.get(page)!(); },
  };
}
