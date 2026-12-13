import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import * as api from '../src/core/index.ts';
import * as forms from '../src/core/controls/form.ts';
import * as workbook from '../src/core/workbook.ts';
import { describeModule } from '../src/core/capabilities.ts';
import { resolveByUrl } from '../src/core/route.ts';
import { checkTemplate } from '../src/core/template.ts';
import { systems } from '../src/systems/registry.ts';
import { renderMatrix } from './support/module-matrix.ts';

test('A17 旧导入与公共入口同源，导出稳定契约，内部会话和文件操作保持私有', () => {
  for (const key of ['applyOverrides', 'assertCaseValid', 'assertSeedInput', 'defineWorkbookSchema', 'fieldSpec',
    'loadWorkbook', 'selectCase', 'WorkbookInputError', 'WorkbookValidationError'] as const) {
    expect(api[key]).toBe(workbook[key]);
  }
  for (const key of Object.keys(forms) as (keyof typeof forms)[]) expect(api[key]).toBe(forms[key]);
  for (const key of ['openCheckpoint', 'verifyReadback', 'verificationMarkdown', 'readMaterial', 'checkBinding',
    'runScenario', 'matchesPageUrl', 'parseRoutePath', 'navigate'] as const) expect(typeof api[key]).toBe('function');
  for (const key of ['ScenarioSessionPool', 'createRunSession', 'createOriginGuard', 'publish', 'read', 'privatePath']) {
    expect(api).not.toHaveProperty(key);
  }
});

test('A01/A06/A17 矩阵与显式注册、选路和工作簿契约一致，逐用例区分预览和提交必填', async ({ baseURL }, info) => {
  const origin = baseURL!;
  const environments = { demo: { local: { baseUrl: origin, timeZone: 'UTC', manualLogin: false } } };
  const paths = new Map(Object.entries({
    profile: '/profile/new', delivery: '/delivery/new', order: '/order/new', 'filing-create': '/filing/new',
    'filing-admin': '/filing/1/admin', 'filing-section-a': '/filing/1/section/a', 'filing-section-b': '/filing/1/section/b',
  }));
  const drafts = new Set(['profile/PROFILE_LITERAL', 'profile/PROFILE_LITERAL_SLASH', 'delivery/DELIVERY_COUNTRY_ONLY']);
  const matrix = [];
  for (const [id, module] of systems.get('demo')!) {
    const declared = describeModule(module);
    expect(declared).toMatchObject({ id, templateVersion: 1, seed: true, dataFile: 'data/demo/' + id + '.xlsx' });
    expect(resolveByUrl(origin + paths.get(id), environments, systems, { system: 'demo' }).module).toBe(id);
    expect(await checkTemplate(declared.dataFile!, module.schema)).toMatchObject({ compatible: true, actualVersion: declared.templateVersion });
    const cases = await api.loadWorkbook(declared.dataFile!, module.schema);
    expect(cases.length).toBeGreaterThan(0);
    let rejected = 0;
    for (const row of cases) {
      api.assertCaseValid(row, module.schema, 'validate');
      api.assertCaseValid(row, module.schema, 'fill');
      if (drafts.has(id + '/' + row.caseId)) {
        expect(() => api.assertCaseValid(row, module.schema, 'seed')).toThrow(/造数需要/);
        rejected++;
      } else api.assertCaseValid(row, module.schema, 'seed');
    }
    matrix.push({ id, cases: cases.length, preview: cases.length, seedReady: cases.length - rejected, seedBlocked: rejected });
  }
  expect(matrix.reduce((sum, row) => sum + row.seedBlocked, 0)).toBe(drafts.size);
  expect(renderMatrix()).toBe(await readFile('docs/archive/v1.3.0/module-matrix.md', 'utf8'));
  await info.attach('workbook-matrix', { contentType: 'application/json', body: JSON.stringify(matrix) });
});
