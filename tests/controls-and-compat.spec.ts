import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {
  normalizeMoney, normalizeSpaces, switchTab, textValue, visibleAlerts, waitForSettled,
} from '../src/core/controls/form.ts';
import { checkTemplate, initTemplate } from '../src/core/template.ts';
import { loadWorkbook, readWorkbookFile, type WorkbookSchema } from '../src/core/workbook.ts';

const schema = {
  moduleId: 'compatibility.example',
  version: 1,
  fields: {
    code: 'text',
    country: { kind: 'enum', options: [{ code: 'CN', aliases: ['中国'] }] },
    note: 'text',
    amount: 'number',
  },
  items: { fields: { sku: 'text' } },
} as const satisfies WorkbookSchema;

function createWorkbook() {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('meta').addRows([
    ['key', 'value'], ['module_id', schema.moduleId], ['template_version', schema.version],
  ]);
  const data = workbook.addWorksheet('data');
  data.addRow(['case_id', 'case_name', 'code', 'country', 'note', 'amount']);
  const items = workbook.addWorksheet('items');
  items.addRow(['case_id', 'line_no', 'sku']);
  return { workbook, data, items };
}

test('不可见字符在用例标识、名称、枚举、正文与明细中汇总并标出单元格和码位', async ({}, info) => {
  const file = info.outputPath('invisible.xlsx');
  const { workbook, data, items } = createWorkbook();
  data.addRows([
    ['bad\u200bid', '订\u00a0单\u200c', '009\ufeff8', '中\u200d国', '有\u200b两个\u00a0空白', 1],
    ['ok', '中文业务用例', '007', '中国', '普通文本', 0],
  ]);
  items.addRow(['ok', 1, 'sku\u200d']);
  await mkdir(dirname(file), { recursive: true });
  await workbook.xlsx.writeFile(file);

  await expect(loadWorkbook(file, schema)).rejects.toMatchObject({
    name: 'WorkbookValidationError',
    issues: [
      ['data', 'A2', 'case_id', 'U+200B'],
      ['data', 'B2', 'case_name', 'U+00A0、U+200C'],
      ['data', 'C2', 'code', 'U+FEFF'],
      ['data', 'D2', 'country', 'U+200D'],
      ['data', 'E2', 'note', 'U+200B、U+00A0'],
      ['items', 'C2', 'sku', 'U+200D'],
    ].map(([sheet, cell, field, codePoints]) => ({
      source: { file, sheet, cell, field },
      message: expect.stringContaining(codePoints!),
    })),
  });
});

test('工作簿兼容测试样例忽略 XLSX 的空样式行，读取中文用例名且保留前导零', async ({}, info) => {
  const file = info.outputPath('styled-blanks.xlsx');
  const { workbook, data, items } = createWorkbook();
  data.addRows([
    ['paid', '已结算订单', '000012', '中国', null, 0],
    ['', '', '', '', '', ''],
  ]);
  data.getCell('A3').border = { bottom: { style: 'thin' } };
  data.getCell('F4').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEBF6FF' } };
  data.getRow(8).height = 25;
  data.getRow(9).values = ['pending', undefined, '000013', 'CN'];
  items.getRow(3).height = 25;
  items.getCell('B4').border = { bottom: { style: 'thin' } };
  items.getRow(6).values = ['paid', 1, '000003'];
  await mkdir(dirname(file), { recursive: true });
  await workbook.xlsx.writeFile(file);

  const cases = await loadWorkbook(file, schema);
  expect(cases.map(({ caseId, source }) => [caseId, source.row])).toEqual([['paid', 2], ['pending', 9]]);
  expect(cases[0]).toMatchObject({ caseName: '已结算订单', items: [{ values: { sku: '000003' } }] });
  expect(cases[0]?.values).toEqual({ code: '000012', country: 'CN', amount: 0 });
  expect(cases[1]?.caseName).toBeUndefined();
});

test('模板输出用例名元数据并兼容缺少该可选列的旧工作簿', async ({}, info) => {
  const generated = info.outputPath('generated.xlsx');
  await initTemplate(generated, schema, {
    rows: [{ case_id: 'first', case_name: '带中文标题', code: '000001' }],
  });
  const result = await loadWorkbook(generated, schema);
  expect(result[0]).toMatchObject({ caseName: '带中文标题', values: { code: '000001' } });

  const current = new ExcelJS.Workbook();
  await current.xlsx.readFile(generated);
  const data = current.getWorksheet('data')!;
  const nameColumn = data.getRow(1).values;
  expect(Array.isArray(nameColumn)).toBe(true);
  const index = (nameColumn as ExcelJS.CellValue[]).indexOf('case_name');
  expect(data.getCell(2, index).numFmt).toBe('@');
  expect((current.getWorksheet('help')?.getColumn(2).values as ExcelJS.CellValue[])).toContain('case_name');

  const legacy = info.outputPath('legacy.xlsx');
  data.spliceColumns(index, 1);
  await current.xlsx.writeFile(legacy);
  expect(await checkTemplate(legacy, schema)).toMatchObject({ compatible: true });
  expect((await loadWorkbook(legacy, schema))[0]?.caseId).toBe('first');
});

test('读取旧版 Numbers 的 sheet.xml 布局，原始工作簿和已有编号工作表保持完整', async ({}, info) => {
  const standard = info.outputPath('standard.xlsx');
  await initTemplate(standard, schema, {
    rows: [{ case_id: 'numbers', case_name: '旧版 Numbers', code: '000017' }],
    items: [{ case_id: 'numbers', line_no: 1, sku: '000013' }],
  });
  const archive = await JSZip.loadAsync(await readFile(standard));
  const originalPart = 'xl/worksheets/sheet2.xml';
  archive.file('xl/worksheets/sheet.xml', await archive.file(originalPart)!.async('uint8array'));
  archive.remove(originalPart);
  for (const member of ['[Content_Types].xml', 'xl/_rels/workbook.xml.rels']) {
    const xml = await archive.file(member)!.async('string');
    const replacement = member.endsWith('.rels') ? './worksheets/sheet.xml' : 'worksheets/sheet.xml';
    archive.file(member, xml.replaceAll('worksheets/sheet2.xml', replacement));
  }
  const originalBytes = await archive.generateAsync({ type: 'nodebuffer' });
  const legacy = info.outputPath('legacy-numbers.xlsx');
  await writeFile(legacy, originalBytes);

  expect((await readWorkbookFile(legacy)).workbook.worksheets.map(sheet => sheet.name))
    .toEqual(['meta', 'data', 'items', 'help']);
  expect((await loadWorkbook(legacy, schema))[0]).toMatchObject({
    caseName: '旧版 Numbers', values: { code: '000017' }, items: [{ values: { sku: '000013' } }],
  });
  expect(await checkTemplate(legacy, schema)).toMatchObject({ compatible: true });
  expect(await readFile(legacy)).toEqual(originalBytes);
});

test('含混合文本节点的辅助页可读，校验正常用例且源文件保持不变', async ({}, info) => {
  const file = info.outputPath('synthetic-feishu-help.xlsx');
  const { workbook, data } = createWorkbook();
  data.addRow(['example', '可用用例', '000041', 'CN']);
  workbook.addWorksheet('help').addRow(['Help Marker']);
  const archive = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
  const member = 'xl/sharedStrings.xml';
  const original = await archive.file(member)!.async('string');
  const modified = original.replace('<si><t>Help Marker</t></si>', '<si><t/><r><t>辅助页说明</t></r></si>');
  expect(modified).not.toBe(original);
  archive.file(member, modified);
  const bytes = await archive.generateAsync({ type: 'nodebuffer' });
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, bytes);

  const [row] = await loadWorkbook(file, schema);
  expect(row).toMatchObject({ caseId: 'example', caseName: '可用用例', values: { code: '000041', country: 'CN' } });
  expect((await readWorkbookFile(file)).workbook.getWorksheet('help')?.getCell('A1').text).toBe('辅助页说明');
  expect(await readFile(file)).toEqual(bytes);
});

test('混合共享字符串与行内字符串保留原文和链接，输入仍报告准确位置', async ({}, info) => {
  const file = info.outputPath('synthetic-feishu-input.xlsx');
  const { workbook, data } = createWorkbook();
  data.addRows([
    ['shared', '共享字符串', '000021', 'CN', { text: 'Shared Marker', hyperlink: 'https://example.invalid/contract' }],
    ['inline', '行内字符串', '000022', 'CN', 'Inline Marker'],
  ]);
  const archive = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
  const shared = 'xl/sharedStrings.xml';
  const sheet = 'xl/worksheets/sheet2.xml';
  const originalShared = await archive.file(shared)!.async('string');
  const originalSheet = await archive.file(sheet)!.async('string');
  const modifiedShared = originalShared.replace('<si><t>Shared Marker</t></si>',
    '<si><t/><r><rPr><u val="single"/></rPr><t>Shared Marker</t></r></si>');
  const modifiedSheet = originalSheet.replace(/<c r="E3"[^>]*>[^<]*<v>\d+<\/v><\/c>/u,
    '<c r="E3" t="inlineStr"><is><t xml:space="preserve">Leading &amp; </t><r><t>&lt;body&gt;</t></r></is></c>');
  expect(modifiedShared).not.toBe(originalShared);
  expect(modifiedSheet).not.toBe(originalSheet);
  archive.file(shared, modifiedShared);
  archive.file(sheet, modifiedSheet);
  const bytes = await archive.generateAsync({ type: 'nodebuffer' });
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, bytes);

  await expect(loadWorkbook(file, schema)).rejects.toMatchObject({
    issues: [
      { source: { file, sheet: 'data', row: 2, field: 'note', cell: 'E2' }, message: expect.stringContaining('删除超链接') },
      { source: { file, sheet: 'data', row: 3, field: 'note', cell: 'E3' }, message: expect.stringContaining('纯文本') },
    ],
  });
  const actual = (await readWorkbookFile(file)).workbook.getWorksheet('data')!;
  expect(actual.getCell('E2').value).toMatchObject({ hyperlink: 'https://example.invalid/contract' });
  expect(actual.getCell('E3').text).toBe('Leading & <body>');
  expect(actual.getCell('C3').value).toBe('000022');
  expect(await readFile(file)).toEqual(bytes);
});

test('XLSX 富文本和公式提示保留单元格位置，不能当作普通输入写入', async ({}, info) => {
  const file = info.outputPath('unsupported-clipboard.xlsx');
  const { workbook, data } = createWorkbook();
  data.addRow(['first', 314, '00001', 'CN', { richText: [{ font: { bold: true }, text: '样式文本' }] },
    { formula: '2+2', result: 4 }]);
  await mkdir(dirname(file), { recursive: true });
  await workbook.xlsx.writeFile(file);

  await expect(loadWorkbook(file, schema)).rejects.toMatchObject({
    issues: [
      { source: { cell: 'E2' }, message: expect.stringContaining('纯文本') },
      { source: { cell: 'F2' }, message: expect.stringContaining('不支持公式') },
      { source: { cell: 'B2' }, message: expect.stringContaining('case_name 应为纯文本') },
    ],
  });
});

test('金额失焦格式化后按业务值比对并保留页面显示值，原用法保持严格', async ({ page }) => {
  await page.setContent(`
    <label>金额 <input id="amount"></label>
    <label>备注 <input id="description"></label>
    <script>
      document.querySelector('#amount').addEventListener('blur', (event) => {
        event.target.value = '￥' + Number(event.target.value).toLocaleString('en-US', { minimumFractionDigits: 2 });
      });
    </script>
  `);
  const amount = page.getByRole('textbox', { name: '金额' });
  await textValue(amount, 1000, normalizeMoney);
  await expect(amount).toHaveValue('￥1,000.00');
  expect(normalizeMoney('-¥ 1,000.50')).toBe('-1000.5');
  expect(normalizeMoney('1,00')).toBe('1,00');
  expect(normalizeSpaces('  审核\u00a0\u00a0 人员  ')).toBe('审核 人员');
  const description = page.getByRole('textbox', { name: '备注' });
  await textValue(description, '原样  空格', 400);
  await expect(description).toHaveValue('原样  空格');
  await textValue(description, null, 400);
  await expect(description).toHaveValue('');
});

test('按可访问名称切换 Tab，等待多个 Loading 消失并读取范围内的可见告警', async ({ page }) => {
  await page.setContent(`
    <div role="tablist">
      <button role="tab" aria-selected="true">基础</button>
      <button role="tab" aria-selected="false" id="detail-tab">明细</button>
    </div>
    <section id="detail" hidden>
      <p class="loading">Loading orders</p>
      <p class="loading">Loading customers</p>
      <p role="alert">数量需大于零</p>
      <p class="red-letter">客户编号不完整</p>
      <p role="alert" hidden>此消息不可见</p>
    </section>
    <p role="alert">其他面板错误</p>
    <script>
      document.querySelector('#detail-tab').onclick = (event) => {
        document.querySelector('[aria-selected=true]').setAttribute('aria-selected', 'false');
        event.target.setAttribute('aria-selected', 'true');
        const detail = document.querySelector('#detail');
        detail.hidden = false;
        setTimeout(() => detail.querySelectorAll('.loading').forEach(node => node.hidden = true), 60);
      };
    </script>
  `);
  await switchTab(page, '明细');
  const detail = page.locator('#detail');
  await waitForSettled(page, detail.locator('.loading'), 1000);
  expect(await visibleAlerts(detail)).toEqual(['数量需大于零']);
  expect(await visibleAlerts(detail, '.red-letter')).toEqual(['客户编号不完整']);
});
