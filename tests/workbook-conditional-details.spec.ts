import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import type { TestInfo } from '@playwright/test';
import ExcelJS from 'exceljs';
import type { PageModule } from '../src/core/module.ts';
import { dataError, run } from '../src/core/run.ts';
import type { RunReport } from '../src/core/run.ts';
import { initTemplate } from '../src/core/template.ts';
import {
  applyOverrides, assertCaseValid, assertSeedInput, defineWorkbookSchema, detailSchemas, loadWorkbook,
  WorkbookValidationError,
} from '../src/core/workbook.ts';
import type { CaseValidationIssue, TypedWorkbookCase } from '../src/core/workbook.ts';

const contract = defineWorkbookSchema({
  moduleId: 'conditional.example', version: 1,
  fields: {
    title: { kind: 'text', requiredForSeed: true },
    enabled_choice: { kind: 'enum', options: [{ code: 'YES' }, { code: 'NO' }] },
    extra: 'text',
    confidential: { kind: 'text', sensitive: true },
    flag: { kind: 'boolean', sensitive: true },
  },
  items: { fields: { amount: { kind: 'number', requiredForSeed: true } } },
}, (row, { mode }) => {
  const choice: 'YES' | 'NO' | null | undefined = row.values.enabled_choice;
  const issues: CaseValidationIssue[] = [];
  if (choice === 'NO' && row.values.extra) issues.push({ field: 'extra', message: '关闭选项时请清空附加说明。' });
  if (mode === 'seed' && choice === 'YES' && !row.values.extra) {
    issues.push({ field: 'extra', message: '开启选项时请填写附加说明。' });
  }
  return issues;
});

function validationError(assert: () => void): WorkbookValidationError {
  try {
    assert();
  } catch (error) {
    if (error instanceof WorkbookValidationError) return error;
    throw error;
  }
  throw new Error('expected a WorkbookValidationError');
}

const row: TypedWorkbookCase<typeof contract> = {
  caseId: 'DRAFT', source: { file: '/tmp/conditional.xlsx', sheet: 'data', row: 8 },
  values: { enabled_choice: 'YES' },
  items: [{ lineNo: 4, source: { file: '/tmp/conditional.xlsx', sheet: 'items', row: 12 }, values: {} }],
};

test('条件校验允许填写草稿，Seed 合并静态与条件必填，冲突在只读模式报错', () => {
  for (const mode of ['validate', 'fill'] as const) {
    expect(() => assertCaseValid(row, contract, mode)).not.toThrow();
    const conflict = { ...row, values: { enabled_choice: 'NO', extra: 'synthetic' } } as const;
    const error = validationError(() => assertCaseValid(conflict, contract, mode));
    expect(error.issues.map(issue => issue.source)).toEqual([{ ...row.source, field: 'extra' }]);
    expect(error.message).toContain('关闭选项时请清空附加说明');
  }

  const error = validationError(() => assertCaseValid(row, contract, 'seed'));
  expect(error.issues.map(issue => issue.source)).toEqual([
    { ...row.source, field: 'title' },
    { ...row.items![0]!.source, field: 'amount' },
    { ...row.source, field: 'extra' },
  ]);
  expect(error.message).toContain('开启选项时请填写附加说明');
});

test('条件问题按明细实际行定位，敏感字段和被附带引用的值均脱敏', () => {
  const sample = 'synthetic-confidential-marker';
  const schema = defineWorkbookSchema({
    moduleId: 'conditional.detail', version: 1,
    fields: contract.fields, items: contract.items,
    details: { appendix: { fields: { confidential: { kind: 'text', sensitive: true }, quantity: 'number' } } },
  }, data => {
    const detail = data.details?.appendix[0];
    const number: number | null | undefined = detail?.values.quantity;
    return [
      { sheet: 'appendix', lineNo: 4, field: 'confidential', message: `匹配到 ${detail?.values.confidential}` },
      { sheet: 'items', lineNo: 4, field: 'amount', message: '请核对该条旧明细。' },
      { sheet: 'appendix', lineNo: 99, field: 'quantity', message: `缺少记录 ${number}，请核对 ${sample} 和 ${data.values.flag}` },
    ];
  });
  const withDetails = {
    ...row, values: { flag: true },
    details: { appendix: [{ lineNo: 4, source: { ...row.source, sheet: 'appendix', row: 17 },
      values: { confidential: sample, quantity: 2 } }] },
  };
  const error = validationError(() => assertCaseValid(withDetails, schema, 'fill'));
  expect(error.issues.map(issue => issue.source)).toEqual([
    { ...row.source, sheet: 'appendix', row: 17, field: 'confidential' },
    { ...row.items![0]!.source, field: 'amount' },
    { ...row.source, sheet: 'appendix', row: 1, field: 'quantity' },
  ]);
  for (const message of [error.message, dataError(error, { schema })]) {
    expect(message).toContain('敏感字段校验未通过');
    expect(message).toContain('缺少记录 2，请核对 [已脱敏] 和 [已脱敏]');
    expect(message).not.toContain(sample);
    expect(message).not.toContain('true');
  }
});

test('校验钩子抛出的正文不会进入错误对象，静态必填问题仍保留', () => {
  const schema = { ...contract, validateCase() { throw new Error('synthetic-thrown-secret'); } };
  const error = validationError(() => assertCaseValid(row, schema, 'seed'));
  expect(error.issues).toHaveLength(3);
  expect(error.message).toContain('模块条件校验未完成');
  expect(error.message).not.toContain('synthetic-thrown-secret');
  expect(error.issues.at(-1)?.cause).toBeUndefined();
});

test('run 使用覆写后的用例校验各模式，冲突在页面准备前被拦截', async ({}, info) => {
  const marker = 'synthetic-override-confidential';
  const schema = defineWorkbookSchema({ ...contract }, (data, { mode }) => {
    if (data.values.enabled_choice === 'NO' && data.values.confidential) {
      return [{ field: 'confidential', message: `${mode}: ${data.values.confidential}` }];
    }
    return [];
  });
  const dataFile = await initTemplate(info.outputPath('conditional.xlsx'), schema, {
    rows: [{ case_id: 'DRAFT', title: 'Synthetic title', enabled_choice: 'YES' }],
  });
  const module: PageModule = {
    schema, autoSaveNotice: '', open: async () => {}, assertReady: async () => {}, fill: async () => {},
    seed: async () => ({ status: 'rejected', reason: 'unexpected submission' }),
  };
  for (const mode of ['validate', 'fill', 'seed'] as const) {
    const reports: RunReport[] = [];
    const result = await run({
      mode, system: 'synthetic', environmentName: 'local', environment: {
        baseUrl: 'http://127.0.0.1:1', manualLogin: false, timeZone: 'UTC',
      }, module, dataFile, caseId: 'DRAFT', overrides: ['enabled_choice=NO', `confidential=${marker}`],
      dryRun: true, json: true, onReport: report => reports.push(report),
      onPrepared: async () => { throw new Error('unexpected page preparation'); },
    });
    expect(result.exitCode).toBe(1);
    expect(reports[0]).toMatchObject({ mode, status: 'failed', error: expect.stringContaining('敏感字段校验未通过'),
      data: { values: { enabled_choice: 'NO', confidential: '[已脱敏]' } } });
    expect(reports[0]?.steps.map(step => step.step)).toEqual(['validate.workbook']);
    expect(JSON.stringify(reports)).not.toContain(marker);
  }
});

const namedContract = defineWorkbookSchema({
  moduleId: 'named.details', version: 2,
  fields: { amount: { kind: 'number', sensitive: true } },
  items: { fields: { code: 'text' } },
  details: {
    contacts: { label: 'Contacts', fields: { name: { kind: 'text', requiredForSeed: true } } },
    ['__proto__']: { fields: { token: 'text' } },
    '--set': { fields: { amount: 'number' } },
  },
});

async function writeNamedWorkbook(info: TestInfo, change?: (workbook: ExcelJS.Workbook) => void) {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('meta').addRows([['key', 'value'], ['module_id', namedContract.moduleId],
    ['template_version', namedContract.version]]);
  workbook.addWorksheet('data').addRows([['case_id', 'enabled', 'amount'], ['active', true, 20], ['draft', false]]);
  workbook.addWorksheet('items').addRows([['case_id', 'line_no', 'code'], ['active', 1, '0007']]);
  workbook.addWorksheet('contacts').addRows([
    ['case_id', 'line_no', 'name'], ['active', 4, 'Two'], ['active', 1, 'One'], ['draft', 'unfinished', 10],
  ]);
  workbook.addWorksheet('__proto__').addRows([['case_id', 'line_no', 'token'], ['active', 1, '0009'],
    ['draft', 'unfinished', 20]]);
  workbook.addWorksheet('--set').addRows([['case_id', 'line_no', 'amount'], ['active', 4, 0]]);
  change?.(workbook);
  const file = info.outputPath('named.xlsx');
  await mkdir(dirname(file), { recursive: true });
  await workbook.xlsx.writeFile(file);
  return file;
}

test('具名明细表独立排序，禁用主用例跳过全部明细，兼容旧 items 和特殊合法表名', async ({}, info) => {
  const file = await writeNamedWorkbook(info);
  const entries = await loadWorkbook(file, namedContract);
  expect(entries.map(entry => entry.caseId)).toEqual(['active']);
  const active = entries[0]!;
  const typed: string | null | undefined = active.details?.contacts[0]?.values.name;
  expect(typed).toBe('One');
  expect(active.items?.map(item => [item.lineNo, item.values])).toEqual([[1, { code: '0007' }]]);
  expect(active.details?.contacts.map(item => [item.lineNo, item.values.name, item.source.row])).toEqual([
    [1, 'One', 3], [4, 'Two', 2],
  ]);
  expect(Object.hasOwn(active.details!, '__proto__')).toBe(true);
  expect(active.details?.__proto__[0]?.values.token).toBe('0009');
  expect(active.details?.['--set'][0]?.values.amount).toBe(0);
  expect(() => assertSeedInput(active, namedContract)).not.toThrow();
  active.details!.contacts[0]!.values.name = null;
  const error = validationError(() => assertSeedInput(active, namedContract));
  expect(error.issues.map(issue => issue.source)).toEqual([{ file, sheet: 'contacts', row: 3, field: 'name' }]);
});

test('用具名表精确报告孤儿、重复行号与缺失页，--set 页和命令覆写按各自定义脱敏', async ({}, info) => {
  const file = await writeNamedWorkbook(info, book => {
    book.getWorksheet('contacts')!.addRows([['active', 1, 'Duplicate'], ['absent', 2, 'Orphan']]);
    book.removeWorksheet('__proto__');
    book.getWorksheet('--set')!.getCell('C2').value = 'not a number';
  });
  let error: unknown;
  try { await loadWorkbook(file, namedContract); } catch (cause) { error = cause; }
  expect(error).toBeInstanceOf(WorkbookValidationError);
  expect((error as WorkbookValidationError).issues.map(issue => issue.source)).toMatchObject([
    { sheet: 'contacts', row: 5, cell: 'B5', field: 'line_no' },
    { sheet: 'contacts', row: 6, cell: 'A6', field: 'case_id' },
    { sheet: '__proto__', row: 1 },
    { sheet: '--set', row: 2, cell: 'C2', field: 'amount' },
  ]);
  expect(dataError(error, { schema: namedContract })).toContain('--set / 第 2 行 / amount / C2：应为 Excel 数字');
  const override = validationError(() => applyOverrides({ ...row, values: {} }, namedContract, ['amount=bad']));
  expect(dataError(override, { schema: namedContract })).toContain('--set / 第 8 行 / amount：敏感字段校验未通过');
});

test('禁用主用例仍禁止具名明细中的公式和 Excel 错误值', async ({}, info) => {
  const file = await writeNamedWorkbook(info, book => {
    book.getWorksheet('contacts')!.getCell('C4').value = { formula: '5+5', result: 10 };
    book.getWorksheet('__proto__')!.getCell('C3').value = { error: '#DIV/0!' };
  });
  await expect(loadWorkbook(file, namedContract)).rejects.toMatchObject({
    issues: [
      { source: { file, sheet: 'contacts', row: 4, field: 'name' }, message: expect.stringContaining('不支持公式') },
      { source: { file, sheet: '__proto__', row: 3, field: 'token' }, message: expect.stringContaining('含错误') },
    ],
  });
});

test('在读取工作簿前拒绝非法 Excel 表名和大小写冲突', async () => {
  for (const name of ['META', 'Data', 'help', 'Items', 'history', '', ' trailing ', "'first", "last'", 'x:y', 'a/b',
    'a\\b', 'a*b', 'a?b', 'a[b', 'a]b', 'x'.repeat(32)]) {
    const schema = { ...namedContract, details: Object.fromEntries([[name, { fields: {} }]]) };
    await expect(loadWorkbook('intentionally-missing.xlsx', schema)).rejects.toThrow(/明细表名称无效或重复/);
  }
  expect(() => detailSchemas({ ...namedContract, details: { Group: { fields: {} }, group: { fields: {} } } }))
    .toThrow(/明细表名称无效或重复/);
  const maximum = '甲'.repeat(31);
  const descriptors = detailSchemas({ ...namedContract, details: { [maximum]: { fields: {} } } });
  expect(descriptors).toMatchObject([{ sheet: 'items', isLegacyItems: true },
    { key: maximum, sheet: maximum, isLegacyItems: false }]);
});

test('A06 动态适用性区分缺键、空值、角色不可见和停用，读取失败不写入', async ({ page }) => {
  const { readQuota } = await import('./support/conditional-field.ts');
  await page.setContent('<input value="001"><input hidden value="0"><span>text</span>');
  const input = page.locator('input');
  const current = { enabled: true, quota: 0 };
  expect(await readQuota({}, 1, input)).toEqual({ reason: 'unsupported' });
  expect(await readQuota({ enabled: false }, 2, input)).toEqual({ reason: 'disabled' });
  await expect(readQuota({}, 2, input)).rejects.toThrow('missing');
  await expect(readQuota({ quota: null }, 2, input)).rejects.toThrow('null');
  await expect(readQuota({ quota: false }, 2, input)).rejects.toThrow('unconfirmed');
  for (const locator of [page.locator('textarea'), input.last(), input, page.locator('span')]) {
    await expect(readQuota(current, 2, locator)).rejects.toThrow(/data.quota 读取/);
  }
  expect(await readQuota(current, 2, input.first())).toEqual({ reason: 'applicable', value: '001' });
  await expect(input.last()).toHaveValue('0');
});
