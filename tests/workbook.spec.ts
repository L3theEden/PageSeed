import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, test, type TestInfo } from '@playwright/test';
import ExcelJS from 'exceljs';
import type { Worksheet } from 'exceljs';
import { applyOverrides, assertSeedInput, loadWorkbook, selectCase, type TypedWorkbookCase, type WorkbookSchema } from '../src/core/workbook.ts';

const schema = {
  moduleId: 'contract.example',
  version: 1,
  fields: {
    code: 'text', note: 'text', count: 'number', active: 'boolean',
    date: 'date', timestamp: 'instant', omitted: 'text',
  },
} satisfies WorkbookSchema;

async function writeWorkbook(
  info: TestInfo,
  edit: (data: Worksheet, meta: Worksheet, workbook: ExcelJS.Workbook) => void,
): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  const meta = workbook.addWorksheet('meta');
  meta.addRows([['key', 'value'], ['module_id', schema.moduleId], ['template_version', schema.version]]);
  const data = workbook.addWorksheet('data');
  data.addRow(['note', 'case_id', 'code', 'count', 'active', 'date', 'timestamp']);
  edit(data, meta, workbook);
  const file = info.outputPath('contract.xlsx');
  await mkdir(dirname(file), { recursive: true });
  await workbook.xlsx.writeFile(file);
  return file;
}

test('reads sparse XLSX rows by header, with zero, false, explicit clear, text codes and date semantics', async ({}, info) => {
  const file = await writeWorkbook(info, (data) => {
    data.addRows([
      ['__CLEAR__', 'zero', '000042', 0, false, '2024-02-29', '2026-12-09T08:30:15+08:00'],
      [],
      ['', 'sparse', '000000', null, null, new Date('2026-12-09T00:00:00Z')],
      [String.raw`\__CLEAR__`, 'literal'],
      [String.raw`\\__CLEAR__`, 'double'],
      [String.raw`C:\files\__CLEAR__`, 'path'],
      [String.raw`literal \__CLEAR__`, 'text'],
    ]);
    data.getColumn('C').numFmt = '@';
    data.getCell('F4').numFmt = 'yyyy-mm-dd';
  });

  const cases = await loadWorkbook(file, schema);
  expect(cases.map(({ caseId }) => caseId)).toEqual(['zero', 'sparse', 'literal', 'double', 'path', 'text']);
  expect(selectCase(cases, 'zero')).toEqual({
    caseId: 'zero',
    source: { file, sheet: 'data', row: 2 },
    values: {
      note: null, code: '000042', count: 0, active: false,
      date: '2024-02-29', timestamp: '2026-12-09T00:30:15.000Z',
    },
  });
  expect(selectCase(cases, 'sparse')).toEqual({
    caseId: 'sparse', source: { file, sheet: 'data', row: 4 }, values: { code: '000000', date: '2026-12-09' },
  });
  expect(selectCase(cases, 'literal').values.note).toBe('__CLEAR__');
  expect(selectCase(cases, 'double').values.note).toBe(String.raw`\__CLEAR__`);
  expect(selectCase(cases, 'path').values.note).toBe(String.raw`C:\files\__CLEAR__`);
  expect(selectCase(cases, 'text').values.note).toBe(String.raw`literal \__CLEAR__`);
  expect(() => selectCase(cases, 'no-case')).toThrow('找不到已启用的 case_id "no-case"');
});

test('rejects data cell problems anywhere in the workbook with field coordinates', async ({}, info) => {
  const invalidCells = [
    { cell: 'C3', field: 'code', value: 42, reason: '前导零' },
    { cell: 'D3', field: 'count', value: '0', reason: 'Excel 数字' },
    { cell: 'E3', field: 'active', value: 'FALSE', reason: 'TRUE/FALSE' },
    { cell: 'F3', field: 'date', value: '2026-02-29', reason: 'YYYY-MM-DD' },
    { cell: 'F3', field: 'date', value: new Date('2026-12-09T03:00:00Z'), reason: '移除时间部分' },
    { cell: 'G3', field: 'timestamp', value: '2026-12-09T08:30:15', reason: '明确时区偏移' },
    { cell: 'G3', field: 'timestamp', value: '2026-12-09T08:30:15-00:00', reason: '明确时区偏移' },
    { cell: 'A3', field: 'note', value: { formula: '5+5', result: 10 }, reason: '不支持公式' },
    { cell: 'A3', field: 'note', value: { error: '#DIV/0!' } as const, reason: 'Excel 单元格含错误' },
    { cell: 'A3', field: 'note', value: { richText: [{ text: 'styled' }] }, reason: '不支持富文本' },
  ];

  for (const { cell, field, value, reason } of invalidCells) {
    const file = await writeWorkbook(info, (data) => {
      data.addRows([['valid', 'selected'], ['irrelevant', 'other-case']]);
      data.getCell(cell).value = value;
      if (typeof value === 'number') data.getCell(cell).numFmt = '000000';
    });
    await expect(loadWorkbook(file, schema)).rejects.toMatchObject({
      source: { file, sheet: 'data', row: 3, field, cell },
      message: expect.stringContaining(reason),
    });
  }
});

test('rejects broken workbook structure with actual positions', async ({}, info) => {
  const invalidSheets: {
    edit: Parameters<typeof writeWorkbook>[1];
    sheet: string;
    row: number;
    field?: string;
    cell?: string;
    reason: string;
  }[] = [
    { edit: (data) => { data.getCell('H1').value = 'typo'; }, sheet: 'data', row: 1, field: 'typo', cell: 'H1', reason: '列名不在' },
    { edit: (data) => { data.getCell('H1').value = 'code'; }, sheet: 'data', row: 1, field: 'code', cell: 'H1', reason: '表头重复' },
    { edit: (data) => { data.getCell('H2').value = 'orphan cell'; }, sheet: 'data', row: 2, field: 'header', cell: 'H2', reason: '没有列标题' },
    { edit: (data) => { data.addRow(['duplicate', 'first']); }, sheet: 'data', row: 3, field: 'case_id', cell: 'B3', reason: 'case_id 重复' },
    { edit: (data) => { data.addRow(['missing id']); }, sheet: 'data', row: 3, field: 'case_id', cell: 'B3', reason: '缺少 case_id' },
    { edit: (data) => { data.mergeCells('A2:A3'); }, sheet: 'data', row: 2, field: 'note', cell: 'A2', reason: '取消合并单元格' },
    { edit: (_data, meta) => { meta.getCell('B3').value = 2; }, sheet: 'meta', row: 3, field: 'template_version', cell: 'B3', reason: '模板版本不兼容' },
    { edit: (_data, _meta, workbook) => { workbook.addWorksheet('items'); }, sheet: 'items', row: 1, reason: '没有明细表契约' },
  ];

  for (const { edit, reason, ...source } of invalidSheets) {
    const file = await writeWorkbook(info, (data, meta, workbook) => {
      data.addRow(['sample', 'first']);
      edit(data, meta, workbook);
    });
    await expect(loadWorkbook(file, schema)).rejects.toMatchObject({
      source: { file, ...source }, message: expect.stringContaining(reason),
    });
  }
});

const itemSchema = {
  moduleId: 'detail.example', version: 2,
  fields: {
    number: { kind: 'text', label: '编号', clearable: false, requiredForSeed: true },
    ordered: 'date',
    country: { kind: 'enum', options: [{ code: 'CA', label: 'Canada', aliases: ['加拿大'] }, { code: 'US', aliases: ['美国'] }] },
    tags: { kind: 'multi', options: [{ code: 'A', aliases: ['甲'] }, { code: 'B', aliases: ['乙'] }] },
    attachment: 'file',
    verified: 'boolean',
    count: 'number',
  },
  items: { fields: { sku: { kind: 'text', requiredForSeed: true }, qty: 'number' } },
} as const satisfies WorkbookSchema;

async function writeDetailWorkbook(info: TestInfo, edit: (data: Worksheet, items: Worksheet, meta: Worksheet) => void) {
  const workbook = new ExcelJS.Workbook();
  const meta = workbook.addWorksheet('meta');
  meta.addRows([['key', 'value'], ['module_id', itemSchema.moduleId], ['template_version', itemSchema.version]]);
  const data = workbook.addWorksheet('data');
  data.addRow(['case_id', 'number', 'ordered', 'country', 'tags', 'attachment', 'verified', 'count', 'enabled']);
  const items = workbook.addWorksheet('items');
  items.addRow(['case_id', 'line_no', 'sku', 'qty', 'enabled']);
  edit(data, items, meta);
  const file = info.outputPath('items.xlsx');
  await mkdir(dirname(file), { recursive: true });
  await workbook.xlsx.writeFile(file);
  return file;
}

test('归一化枚举和多选、附件相对路径、时区占位符与已排序的明细，并跳过草稿', async ({}, info) => {
  const file = await writeDetailWorkbook(info, (data, items) => {
    data.addRows([
      ['active', 'code-{{run.id}}', '{{today+1d}}', '加拿大', '甲；B', 'shipment.txt', false, 0],
      ['draft', 12345, '非日期', '非法枚举', '甲;;乙', '未上传.txt', '错误', 'abc', false],
      ['separate', '000001', '{{today-1d}}', 'US', null, null, null, null, true],
      ['', '', ''],
    ]);
    items.addRows([
      ['active', 3, '000002', 7],
      ['draft', '非法行号', 1234, '未完成'],
      ['active', 1, '000001', 0],
      ['active', 2, '草稿', '', false],
      ['separate', 1, '独立行', 1],
    ]);
  });
  const attachment = join(dirname(file), 'shipment.txt');
  await writeFile(attachment, '测试附件');
  const options = { runId: 'test-9', now: new Date('2026-12-31T23:45:00Z'), timeZone: 'Asia/Shanghai' };
  const cases: TypedWorkbookCase<typeof itemSchema>[] = await loadWorkbook(file, itemSchema, options);
  expect(cases.map(({ caseId }) => caseId)).toEqual(['active', 'separate']);
  const active = selectCase(cases, 'active');
  const country: 'CA' | 'US' | null | undefined = active.values.country;
  const count: number | null | undefined = active.values.count;
  expect(country).toBe('CA');
  expect(count).toBe(0);
  expect(active.values).toEqual({
    number: 'code-test-9', ordered: '2027-01-02', country: 'CA',
    tags: ['A', 'B'], attachment, verified: false, count: 0,
  });
  expect(active.items?.map(({ lineNo, values, source }) => [lineNo, values, source.row])).toEqual([
    [1, { sku: '000001', qty: 0 }, 4], [3, { sku: '000002', qty: 7 }, 2],
  ]);
  expect(selectCase(cases, 'separate').values.ordered).toBe('2026-12-31');
  expect(() => assertSeedInput(active, itemSchema)).not.toThrow();

  const updated = applyOverrides(active, itemSchema, ['country=美国', 'number=tmp={{run.id}}', 'verified=TRUE', 'count=2.5'], options);
  expect(updated.values).toMatchObject({ country: 'US', number: 'tmp=test-9', verified: true, count: 2.5 });
  expect(active.values.country).toBe('CA');
  expect(() => applyOverrides(active, itemSchema, ['number=__CLEAR__', 'unknown=x'])).toThrow(/工作簿有 2 项/);
});

test('一次报告多个工作表及单元格的中文错误和修正方式', async ({}, info) => {
  const file = await writeDetailWorkbook(info, (data, items, meta) => {
    meta.getCell('B3').value = 1;
    data.addRows([
      ['active', 900, '{{today+99999d}}', '非法枚举', '甲;A', '不存在.txt', false, 0],
      ['draft', { formula: '5+5', result: 10 }, null, null, null, null, null, null, false],
    ]);
    items.addRows([
      ['active', 1, '000001', 1],
      ['active', 1, '000002', 2],
      ['missing', 3, '000003', 3],
      ['active', 0, '000004', 4],
      ['active', 4, { hyperlink: 'https://example.invalid', text: 'ABC' }, 5],
    ]);
  });
  await expect(loadWorkbook(file, itemSchema)).rejects.toMatchObject({
    name: 'WorkbookValidationError',
    issues: ([
      ['meta', 'B3', '模板版本不兼容'],
      ['data', 'B2', '前导零'],
      ['data', 'C2', '占位符无效'],
      ['data', 'D2', '枚举值无效'],
      ['data', 'E2', '多选包含重复项'],
      ['data', 'F2', '附件不存在'],
      ['data', 'B3', '不支持公式'],
      ['items', 'B5', 'line_no 应为正整数'],
      ['items', 'C6', '删除超链接'],
      ['items', 'B3', 'line_no 重复'],
      ['items', 'A4', '缺少关联'],
    ] as const).map(([sheet, cell, reason]) => ({
      message: expect.stringContaining(reason), source: { file, sheet, cell },
    })),
  });
});

test('造数要求与局部填写的工作簿校验分开', async ({}, info) => {
  const file = await writeDetailWorkbook(info, (data, items) => {
    data.addRow(['active']);
    items.addRow(['active', 1]);
  });
  const [only] = await loadWorkbook(file, itemSchema);
  expect(only?.values).toEqual({});
  expect(() => assertSeedInput(only!, itemSchema)).toThrow(/工作簿有 2 项/);
});
