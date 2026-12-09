import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { expect, test, type TestInfo } from '@playwright/test';
import ExcelJS from 'exceljs';
import type { Worksheet } from 'exceljs';
import { loadWorkbook, selectCase, type WorkbookSchema } from '../src/core/workbook.ts';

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
  expect(() => selectCase(cases, 'no-case')).toThrow('case_id "no-case" not found');
});

test('rejects data cell problems anywhere in the workbook with field coordinates', async ({}, info) => {
  const invalidCells = [
    { cell: 'C3', field: 'code', value: 42, reason: 'leading zeroes' },
    { cell: 'D3', field: 'count', value: '0', reason: 'Excel number' },
    { cell: 'E3', field: 'active', value: 'FALSE', reason: 'TRUE/FALSE' },
    { cell: 'F3', field: 'date', value: '2026-02-29', reason: 'YYYY-MM-DD' },
    { cell: 'F3', field: 'date', value: new Date('2026-12-09T03:00:00Z'), reason: 'without a time' },
    { cell: 'G3', field: 'timestamp', value: '2026-12-09T08:30:15', reason: 'known offset' },
    { cell: 'G3', field: 'timestamp', value: '2026-12-09T08:30:15-00:00', reason: 'known offset' },
    { cell: 'A3', field: 'note', value: { formula: '5+5', result: 10 }, reason: 'formulas are not supported' },
    { cell: 'A3', field: 'note', value: { error: '#DIV/0!' } as const, reason: 'Excel error cell' },
    { cell: 'A3', field: 'note', value: { richText: [{ text: 'styled' }] }, reason: 'unsupported cell type' },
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
    { edit: (data) => { data.getCell('H1').value = 'typo'; }, sheet: 'data', row: 1, field: 'typo', cell: 'H1', reason: 'unknown data column' },
    { edit: (data) => { data.getCell('H1').value = 'code'; }, sheet: 'data', row: 1, field: 'code', cell: 'H1', reason: 'duplicate column' },
    { edit: (data) => { data.getCell('H2').value = 'orphan cell'; }, sheet: 'data', row: 2, field: 'header', cell: 'H2', reason: 'no column header' },
    { edit: (data) => { data.addRow(['duplicate', 'first']); }, sheet: 'data', row: 3, field: 'case_id', cell: 'B3', reason: 'duplicate case_id' },
    { edit: (data) => { data.addRow(['missing id']); }, sheet: 'data', row: 3, field: 'case_id', cell: 'B3', reason: 'missing case_id' },
    { edit: (data) => { data.mergeCells('A2:A3'); }, sheet: 'data', row: 2, field: 'note', cell: 'A2', reason: 'merged cells' },
    { edit: (_data, meta) => { meta.getCell('B3').value = 2; }, sheet: 'meta', row: 3, field: 'template_version', cell: 'B3', reason: 'incompatible template version' },
    { edit: (_data, _meta, workbook) => { workbook.addWorksheet('items'); }, sheet: 'items', row: 1, reason: 'no detail-table schema' },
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
