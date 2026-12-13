import { link, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import { checkTemplate, initTemplate, upgradeTemplate } from '../src/core/template.ts';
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

test('跨版本按字段键迁移用例和明细，保留草稿、固定值、相对附件与废弃列', async ({}, info) => {
  const old = {
    moduleId: schema.moduleId, version: 1,
    fields: { old_note: 'text', day: 'date', code: 'text', caption: 'text', attachment: 'file', active: 'boolean' },
    items: { fields: { quantity: 'number', sku: 'text', old_category: 'text' } },
  } as const satisfies WorkbookSchema;
  const current = {
    ...schema, fields: { ...schema.fields, active: 'boolean', caption: 'text', attachment: 'file' },
  } as const satisfies WorkbookSchema;
  const original = info.outputPath('old', 'original.xlsx');
  const output = info.outputPath('new', 'upgrade.xlsx');
  const nativeDate = new Date('2026-12-31T00:00:00Z');
  await initTemplate(original, old, {
    rows: [
      { case_id: '0001', case_name: '含前导零的用例', enabled: true, code: '001234', day: nativeDate,
        active: false, caption: '{{run.id}}', attachment: 'fixture.txt', old_note: '旧备注' },
      { case_id: 'DRAFT', case_name: '草稿', enabled: false, code: 72, old_note: '草稿备注' },
      { case_id: 'CLEAR', caption: '__CLEAR__' },
      { case_id: 'LITERAL', caption: '\\__CLEAR__' },
    ],
    items: [
      { case_id: '0001', line_no: 2, sku: '000008', quantity: 0, old_category: '旧分类' },
      { case_id: '0001', line_no: 1, sku: '000007', quantity: 1 },
      { case_id: 'DRAFT', line_no: 2, sku: 97, enabled: false },
    ],
  });
  const attachment = info.outputPath('old', 'fixture.txt');
  await writeFile(attachment, 'synthetic attachment');
  const before = await readFile(original);
  const result = await upgradeTemplate(original, output, current);
  expect(result).toMatchObject({ file: output, previousVersion: 1, version: 2, sheets: [
    { sheet: 'data', rows: 4, added: ['country', 'when'], deprecated: ['old_note'] },
    { sheet: 'items', rows: 3, added: [], deprecated: ['old_category'] },
  ] });
  expect(result.warnings.join(' ')).toContain('原值保存在 help');
  expect(JSON.stringify(result)).not.toContain('草稿备注');
  expect(await readFile(original)).toEqual(before);
  expect(await checkTemplate(output, current)).toMatchObject({ compatible: true, differences: [] });
  const rows = await loadWorkbook(output, current, { runId: 'resolved-at-runtime' });
  expect(rows.map(row => row.caseId)).toEqual(['0001', 'CLEAR', 'LITERAL']);
  expect(rows[0]).toMatchObject({
    caseName: '含前导零的用例',
    values: { code: '001234', day: '2026-12-31', active: false, caption: 'resolved-at-runtime', attachment },
    items: [
      { lineNo: 1, values: { sku: '000007', quantity: 1 } },
      { lineNo: 2, values: { sku: '000008', quantity: 0 } },
    ],
  });
  expect(rows[1]?.values.caption).toBeNull();
  expect(rows[2]?.values.caption).toBe('__CLEAR__');
  const updated = new ExcelJS.Workbook();
  await updated.xlsx.readFile(output);
  const main = updated.getWorksheet('data')!;
  expect(main.getCell('A2')).toMatchObject({ value: '0001', numFmt: '@' });
  expect(main.getCell('C2')).toMatchObject({ value: '001234', numFmt: '@' });
  expect(main.getCell('E2').value).toEqual(nativeDate);
  expect(main.getCell('H2').value).toBe('{{run.id}}');
  expect(main.getCell('I2').value).toBe('../old/fixture.txt');
  expect([main.getCell('A3').value, main.getCell('B3').value, main.getCell('C3').value]).toEqual(['DRAFT', false, 72]);
  const details = updated.getWorksheet('items')!;
  expect(details.getCell('B2').value).toBe(2);
  expect(details.getCell('D2')).toMatchObject({ value: '000008', numFmt: '@' });
  expect(details.getCell('C4').value).toBe(false);
  expect(details.getCell('D4').value).toBe(97);

  const withoutItems = { ...current, version: 3, items: undefined };
  const next = info.outputPath('new', 'upgrade-again.xlsx');
  await upgradeTemplate(output, next, withoutItems);
  expect(await checkTemplate(next, withoutItems)).toMatchObject({ compatible: true });
  expect(await loadWorkbook(next, withoutItems)).toHaveLength(3);
  const archived = new ExcelJS.Workbook();
  await archived.xlsx.readFile(next);
  const help = archived.getWorksheet('help')!;
  const values: unknown[] = [];
  help.eachRow(row => { values.push(row.getCell(6).value); });
  expect(values).toEqual(expect.arrayContaining(['旧备注', '草稿备注', '旧分类', '000008', 97]));
});

test('升级拒绝不同模块、覆盖和无效迁移，保留原文件与并发成功输出', async ({}, info) => {
  const original = info.outputPath('original.xlsx');
  const output = info.outputPath('upgrade.xlsx');
  const invalidOutput = info.outputPath('invalid.xlsx');
  const old = { ...schema, version: 1, fields: { ...schema.fields, code: 'number' } } as const;
  await initTemplate(original, old, { rows: [{ case_id: 'ONE', code: 42 }] });
  const before = await readFile(original);
  await expect(upgradeTemplate(original, original, old)).rejects.toThrow('需要新输出路径');
  for (const [name, create] of [['hard', link], ['symbolic', symlink]] as const) {
    const alias = info.outputPath(name + '.xlsx');
    await create(original, alias);
    await expect(upgradeTemplate(original, alias, old)).rejects.toThrow('需要新输出路径');
    expect(await readFile(alias)).toEqual(before);
  }
  await expect(upgradeTemplate(original, output, { ...old, moduleId: 'another.module' })).rejects.toThrow('应属于模块');
  await expect(upgradeTemplate(original, invalidOutput, schema)).rejects.toThrow('迁移后的数据未通过新模板校验');
  await expect(readFile(invalidOutput)).rejects.toMatchObject({ code: 'ENOENT' });
  const writes = await Promise.allSettled([upgradeTemplate(original, output, old), upgradeTemplate(original, output, old)]);
  expect(writes.map(write => write.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(writes.find(write => write.status === 'rejected')).toMatchObject({
    reason: expect.objectContaining({ message: expect.stringContaining('模板已存在') }),
  });
  expect((await loadWorkbook(output, old))[0]?.values.code).toBe(42);
  expect(await readFile(original)).toEqual(before);
  expect((await readdir(info.outputDir)).filter(name => name.startsWith('.pageseed-upgrade-'))).toEqual([]);
});

test('具名明细与 items 同时生成，升级保留字段值并归档退役工作表', async ({}, info) => {
  const old = {
    ...schema, version: 1,
    details: {
      members: { label: '成员目录', fields: { member_code: 'text', membership_day: 'date', old_role: 'text' } },
      retired: { fields: { old_ref: 'text' } },
    },
  } as const satisfies WorkbookSchema;
  const target = {
    ...schema,
    details: {
      members: { label: '成员目录', fields: { member_code: 'text', membership_day: 'date', role: {
        kind: 'enum', options: [{ code: 'OWNER', label: '负责人' }, { code: 'VIEWER', label: '查阅者' }],
      } } },
      'docs & refs': { fields: { attachment_ref: 'text' } },
    },
  } as const satisfies WorkbookSchema;
  const from = info.outputPath('named-original.xlsx');
  const out = info.outputPath('named-upgraded.xlsx');
  const nativeDay = new Date('2026-12-30T00:00:00Z');
  await initTemplate(from, old, {
    rows: [{ case_id: '0001', code: '00002' }],
    items: [{ case_id: '0001', line_no: 1, sku: '00003' }],
    details: {
      members: [{ case_id: '0001', line_no: 1, member_code: '00004', membership_day: nativeDay, old_role: '保留旧角色' }],
      retired: [{ case_id: '0001', line_no: 1, old_ref: '00005' }],
    },
  });
  const original = await readFile(from);
  const check = await checkTemplate(from, target);
  expect(check.compatible).toBe(false);
  expect(check.sheets).toEqual(expect.arrayContaining([
    { sheet: 'members', missing: ['role'], unexpected: ['old_role (F1)'] },
    { sheet: 'docs & refs', missing: ['case_id', 'line_no', 'enabled', 'attachment_ref'], unexpected: [] },
  ]));
  expect(check.differences).toEqual(expect.arrayContaining([expect.stringContaining('工作表 retired 不属于当前契约')]));
  expect(await upgradeTemplate(from, out, target)).toMatchObject({ sheets: [
    { sheet: 'data', rows: 1 },
    { sheet: 'items', rows: 1 },
    { sheet: 'members', rows: 1, added: ['role'], deprecated: ['old_role'] },
    { sheet: 'docs & refs', rows: 0, added: ['case_id', 'line_no', 'enabled', 'attachment_ref'] },
    { sheet: 'retired', rows: 0, deprecated: ['case_id', 'line_no', 'enabled', 'old_ref'] },
  ] });
  expect(await readFile(from)).toEqual(original);
  expect(await checkTemplate(out, target)).toMatchObject({ compatible: true, differences: [] });
  const [row] = await loadWorkbook(out, target);
  expect(row).toMatchObject({
    caseId: '0001', values: { code: '00002' }, items: [{ lineNo: 1, values: { sku: '00003' } }],
    details: { members: [{ lineNo: 1, values: { member_code: '00004', membership_day: '2026-12-30' } }] },
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(out);
  expect(workbook.worksheets.map(({ name }) => name)).toEqual(['meta', 'data', 'items', 'members', 'docs & refs', 'help']);
  const members = workbook.getWorksheet('members')!;
  expect(members.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
  expect(members.getCell('D2')).toMatchObject({ value: '00004', numFmt: '@' });
  expect(members.getCell('E2')).toMatchObject({ value: nativeDay, numFmt: 'yyyy-mm-dd' });
  expect(members.getCell('F2').dataValidation).toMatchObject({ type: 'list', formulae: ['PageSeed_Enum_2'] });
  expect(workbook.definedNames.getRanges('PageSeed_Enum_2').ranges).toEqual(['help!$I$2:$I$3']);
  const help = workbook.getWorksheet('help')!;
  const helpRows: unknown[][] = [];
  help.eachRow(row => { helpRows.push([1, 2, 3, 4, 5, 6].map(column => row.getCell(column).value)); });
  expect(helpRows).toEqual(expect.arrayContaining([
    ['members', 'line_no', '明细顺序', '正整数', '是', expect.stringContaining('成员目录')],
    ['members', 'F2', '0001', 1, 'old_role', '保留旧角色'],
    ['retired', 'D2', '0001', 1, 'old_ref', '00005'],
  ]));

  workbook.addWorksheet('unrelated').addRows([['note'], ['拒绝丢弃此工作表']]);
  const unrecognized = info.outputPath('unrecognized.xlsx');
  await workbook.xlsx.writeFile(unrecognized);
  await expect(upgradeTemplate(unrecognized, info.outputPath('unrecognized-upgrade.xlsx'), target)).rejects.toThrow('契约外工作表 unrelated');
});
