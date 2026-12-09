import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import { checkTemplate, initTemplate } from '../src/core/template.ts';
import { loadWorkbook, type WorkbookSchema } from '../src/core/workbook.ts';

const schema = {
  moduleId: 'template.example',
  version: 2,
  fields: {
    code: { kind: 'text', label: '业务编号', requiredForSeed: true },
    country: { kind: 'enum', label: '国家或地区', options: [
      { code: 'CN', label: 'China', aliases: ['中国'] },
      { code: 'CA', label: 'Canada', aliases: ['加拿大'] },
      { code: 'A_LONG_STABLE_CODE', aliases: ['仅用于长列表示例'] },
    ] },
    day: 'date',
    when: 'instant',
  },
  items: { fields: { sku: 'text', quantity: 'number' } },
} as const satisfies WorkbookSchema;

test('生成中英文可维护的 XLSX 模板，保留前导零、原生纯日期、枚举下拉和明细关系', async ({}, info) => {
  const path = info.outputPath('generated', 'template.xlsx');
  await initTemplate(path, schema, {
    rows: [{ case_id: 'EXAMPLE_001', enabled: true, code: '001234', country: 'CN',
      day: new Date('2026-12-31T00:00:00Z'), when: '2026-12-31T12:00:01+08:00' }],
    items: [{ case_id: 'EXAMPLE_001', line_no: 1, sku: '000007', quantity: 0 }],
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path);
  expect(workbook.worksheets.map(({ name }) => name)).toEqual(['meta', 'data', 'items', 'help']);
  const data = workbook.getWorksheet('data')!;
  expect(data.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
  expect(data.getCell('C2').numFmt).toBe('@');
  expect(data.getCell('E2').numFmt).toBe('yyyy-mm-dd');
  expect(data.getCell('D2').dataValidation).toMatchObject({ type: 'list', formulae: ['PageSeed_Enum_1'] });
  expect(workbook.definedNames.getRanges('PageSeed_Enum_1').ranges).toEqual(['help!$H$2:$H$4']);
  expect(workbook.getWorksheet('help')?.getCell('C4').value).toBe('明细顺序');
  expect(await checkTemplate(path, schema)).toMatchObject({ compatible: true, actualVersion: 2, differences: [] });
  const [row] = await loadWorkbook(path, schema);
  expect(row?.values).toEqual({ code: '001234', country: 'CN', day: '2026-12-31', when: '2026-12-31T04:00:01.000Z' });
  expect(row?.items?.[0]).toMatchObject({ lineNo: 1, values: { sku: '000007', quantity: 0 } });
});

test('升级检查显示版本与列差异，不写回旧工作簿', async ({}, info) => {
  const path = info.outputPath('obsolete.xlsx');
  const original = {
    ...schema, version: 1,
    fields: { code: 'text', country: 'text', obsolete: 'text' },
  } as const satisfies WorkbookSchema;
  await initTemplate(path, original);
  const before = await readFile(path);
  const result = await checkTemplate(path, schema);
  expect(result).toMatchObject({
    compatible: false, expectedVersion: 2, actualVersion: 1,
    sheets: expect.arrayContaining([{ sheet: 'data', missing: ['day', 'when'], unexpected: ['obsolete (E1)'] }]),
  });
  expect(result.differences).toContain('模板版本当前为 1，需要 2。请生成新模板并按字段键迁移副本。');
  await expect(initTemplate(path, schema)).rejects.toThrow('模板已存在');
  expect(await readFile(path)).toEqual(before);
});

test('缺少可选字段的旧布局可继续按字段键读取', async ({}, info) => {
  const path = info.outputPath('sparse.xlsx');
  await initTemplate(path, { ...schema, fields: { code: 'text' } }, { rows: [{ case_id: 'EXAMPLE_001' }] });
  const result = await checkTemplate(path, schema);
  expect(result.compatible).toBe(true);
  expect(result.differences).toContain('data 的可选列可补齐 country、day、when。');
  expect((await loadWorkbook(path, schema))[0]?.caseId).toBe('EXAMPLE_001');
});
