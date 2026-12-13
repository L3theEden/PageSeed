import { randomUUID } from 'node:crypto';
import { link, mkdir, open, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import ExcelJS from 'exceljs';
import type { Cell, Worksheet } from 'exceljs';
import { detailSchemas, fieldSpec, loadWorkbook, readWorkbookFile } from './workbook.ts';
import type { FieldKind, WorkbookSchema } from './workbook.ts';
import { assertVisibleWorkbookText, isBlank } from './workbook-fields.ts';

export type TemplateRow = Readonly<Record<string, string | number | boolean | Date | null>>;

export interface TemplateExample {
  rows?: readonly TemplateRow[];
  items?: readonly TemplateRow[];
  details?: Readonly<Record<string, readonly TemplateRow[]>>;
}

export interface TemplateCheckResult {
  compatible: boolean;
  expectedVersion: number;
  actualVersion: number | string | null;
  differences: string[];
  sheets: { sheet: string; missing: string[]; unexpected: string[] }[];
}

export interface TemplateUpgradeResult {
  file: string;
  previousVersion: number;
  version: number;
  sheets: { sheet: string; rows: number; added: string[]; deprecated: string[] }[];
  warnings: string[];
}

const labels: Record<FieldKind, string> = {
  text: '文本', number: '数字', boolean: '布尔值', date: '日期（YYYY-MM-DD）',
  instant: '带时区的 ISO 时间', enum: '枚举代码', multi: '分号分隔的多选项', file: '附件路径',
};

function styleHeader(sheet: Worksheet) {
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF234563' } };
}

function inputColumns(name: string, fields: WorkbookSchema['fields']) {
  return ['case_id', ...(name === 'data' ? [] : ['line_no']), 'enabled',
    ...Object.keys(fields), ...(name === 'data' ? ['case_name'] : [])];
}

function makeInputSheet(workbook: ExcelJS.Workbook, name: string, fields: WorkbookSchema['fields'],
  rows: readonly TemplateRow[],
) {
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  const fieldsInOrder = inputColumns(name, fields);
  if (new Set(fieldsInOrder).size !== fieldsInOrder.length) {
    throw new Error(`${name} 的 schema 字段与保留表头冲突。请修正模块字段名。`);
  }
  sheet.columns = fieldsInOrder.map((key) => {
    const definition = fields[key];
    const kind = definition ? fieldSpec(definition).kind :
      key === 'case_id' || key === 'case_name' ? 'text' : undefined;
    const numFmt = kind === 'date' ? 'yyyy-mm-dd' :
      kind !== undefined && kind !== 'number' && kind !== 'boolean' ? '@' : undefined;
    return { header: key, key, width: Math.max(key.length + 5, 22), style: numFmt ? { numFmt } : undefined };
  });
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!fieldsInOrder.includes(key)) throw new Error(`${name} 的模板样例含未知字段 ${key}。`);
    }
    sheet.addRow(fieldsInOrder.map((key) => row[key]));
  }
  styleHeader(sheet);
  return sheet;
}

function createTemplate(schema: WorkbookSchema, example: TemplateExample) {
  if (example.items?.length && !schema.items) throw new Error('此模块无明细表契约，无法写入 items 样例。');
  const definitions = detailSchemas(schema);
  const namedExamples = new Map(Object.entries(example.details ?? {}));
  for (const key of namedExamples.keys()) {
    if (!definitions.some(detail => !detail.isLegacyItems && detail.key === key)) {
      throw new Error(`模板样例的工作表 ${key} 未在 details 中声明。`);
    }
  }
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'PageSeed';
  const meta = workbook.addWorksheet('meta');
  meta.columns = [{ width: 26 }, { width: 60 }];
  meta.addRows([['key', 'value'], ['module_id', schema.moduleId], ['template_version', schema.version]]);
  styleHeader(meta);
  const data = makeInputSheet(workbook, 'data', schema.fields, example.rows ?? [{ case_id: 'EXAMPLE_001', enabled: true }]);
  const details = definitions.map(definition => {
    const rows = definition.isLegacyItems ? example.items : namedExamples.get(definition.key);
    return { ...definition, worksheet: makeInputSheet(workbook, definition.sheet, definition.fields, rows ?? []) };
  });
  const inputSheetNames = [data.name, ...details.map(detail => detail.sheet)].join(' / ');
  const help = workbook.addWorksheet('help', { views: [{ state: 'frozen', ySplit: 1 }] });
  help.columns = [{ width: 14 }, { width: 23 }, { width: 22 }, { width: 23 }, { width: 18 }, { width: 66 }];
  help.addRows([
    ['工作表', '字段', '名称', '类型', '造数必填', '说明'],
    [inputSheetNames, 'case_id', '用例标识', '文本', '是', '主表用例编号唯一，明细表填写对应的主表编号。含前导零时必须以文本输入。'],
    [inputSheetNames, 'enabled', '启用', '布尔值', '否', '留空默认为启用。FALSE 将该行保留为草稿。'],
    ...details.map(({ sheet, label }) => [sheet, 'line_no', '明细顺序', '正整数', '是',
      `${label ? `${label}。` : ''}同一工作表内同一用例的行号不可重复。`]),
    ['data', 'case_name', '用例名称', '文本', '否', '可填写中文说明，用于查看用例和运行记录。'],
  ]);
  styleHeader(help);
  let enumCount = 0;
  function describeSheet(sheet: Worksheet, fields: WorkbookSchema['fields']) {
    for (const [key, definition] of Object.entries(fields)) {
      const spec = fieldSpec(definition);
      const choices = spec.options?.map(({ code, label, aliases }) =>
        [code, label, ...aliases ?? []].filter(Boolean).join(' / ')).join('；');
      const description = [spec.description, choices, spec.clearable !== false ? '填 __CLEAR__ 可清空。' : '不可显式清空。']
        .filter(Boolean).join(' ');
      help.addRow([sheet.name, key, spec.label ?? key, labels[spec.kind], spec.requiredForSeed ? '是' : '否', description]);
      if (spec.kind !== 'enum' || spec.options.length === 0) continue;
      const rangeName = `PageSeed_Enum_${++enumCount}`;
      const optionsColumn = help.getColumn(7 + enumCount);
      optionsColumn.hidden = true;
      for (const [index, option] of spec.options.entries()) help.getCell(index + 2, optionsColumn.number).value = option.code;
      const columnRef = optionsColumn.letter;
      workbook.definedNames.add(`help!$${columnRef}$2:$${columnRef}$${spec.options.length + 1}`, rangeName);
      const inputColumn = sheet.getColumn(key);
      // Use a named range instead of the 255-character inline limit for Excel validation lists.
      for (let row = 2; row <= Math.max(201, sheet.rowCount); row++) {
        sheet.getCell(row, inputColumn.number).dataValidation = {
          type: 'list', formulae: [rangeName], allowBlank: true,
          showInputMessage: true, promptTitle: '稳定代码', prompt: '可从下拉选代码，或粘贴已配置的别名。',
        };
      }
    }
  }
  describeSheet(data, schema.fields);
  for (const { worksheet, fields } of details) describeSheet(worksheet, fields);
  return workbook;
}

export async function initTemplate(path: string, schema: WorkbookSchema, example: TemplateExample = {}): Promise<string> {
  const file = resolve(path);
  if (extname(file).toLowerCase() !== '.xlsx') throw new Error('模板输出路径应使用 .xlsx 扩展名。');
  const workbook = createTemplate(schema, example);
  const buffer = await workbook.xlsx.writeBuffer();
  await mkdir(dirname(file), { recursive: true });
  try {
    await writeFile(file, new Uint8Array(buffer), { flag: 'wx' });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`模板已存在 ${file}。请另选文件名，旧工作簿未写入。`, { cause });
    }
    throw cause;
  }
  return file;
}

type TemplateValue = TemplateRow[string];
type ArchivedCell = [sheet: TemplateValue, address: TemplateValue, caseId: TemplateValue,
  lineNo: TemplateValue, field: TemplateValue, value: TemplateValue];
const archiveTitle = 'PageSeed 模板升级归档（仅供查阅）';

function copyValue(cell: Cell): TemplateValue {
  const value = cell.value;
  if (cell.isMerged || (typeof value === 'object' && value !== null && !(value instanceof Date))) {
    throw new Error(`${cell.worksheet.name}!${cell.address} 无法原样迁移。请取消合并，将公式、错误、富文本和链接改为固定值。`);
  }
  return value ?? null;
}

function oldColumnMap(sheet: Worksheet): Map<number, string> {
  const columns = new Map<number, string>();
  const seen = new Set<string>();
  sheet.getRow(1).eachCell((cell, column) => {
    const field = copyValue(cell);
    if (isBlank(field)) return;
    if (typeof field !== 'string' || field.trim() !== field || field === '__CLEAR__' || seen.has(field)) {
      throw new Error(`${sheet.name}!${cell.address} 应为唯一的稳定文本列名。请在源工作簿修正后重试。`);
    }
    assertVisibleWorkbookText(field);
    columns.set(column, field);
    seen.add(field);
  });
  const required = sheet.name === 'data' ? ['case_id'] : ['case_id', 'line_no'];
  const missing = required.filter(field => !seen.has(field));
  if (missing.length) throw new Error(`${sheet.name} 缺少必需列 ${missing.join('、')}。`);
  return columns;
}

function migrateSheet(name: string, source: Worksheet | undefined, fields: WorkbookSchema['fields'] | undefined,
  from: string, out: string,
) {
  const target = fields ? inputColumns(name, fields) : [];
  const targetColumns = new Set(target);
  const columns = source ? oldColumnMap(source) : new Map<number, string>();
  const sourceColumns = new Set(columns.values());
  const added = target.filter(field => !sourceColumns.has(field));
  const deprecated = [...sourceColumns].filter(field => !targetColumns.has(field));
  const rows: TemplateRow[] = [];
  const archived: ArchivedCell[] = [];
  const fromDir = dirname(from);
  const outDir = dirname(out);
  source?.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const data = new Map<string, { value: TemplateValue; address: string }>();
    row.eachCell((cell, column) => {
      const value = copyValue(cell);
      if (isBlank(value)) return;
      const field = columns.get(column);
      if (!field) throw new Error(`${name}!${cell.address} 有值但缺少列标题。请在源工作簿补齐表头。`);
      data.set(field, { value, address: cell.address });
    });
    const carried: [string, TemplateValue][] = [];
    const caseId = data.get('case_id')?.value ?? null;
    const lineNo = name === 'data' ? null : data.get('line_no')?.value ?? null;
    for (const [field, { value, address }] of data) {
      if (!targetColumns.has(field)) {
        archived.push([name, address, caseId, lineNo, field, value]);
        continue;
      }
      const definition = fields && Object.hasOwn(fields, field) ? fields[field] : undefined;
      const movedAttachment = fromDir !== outDir && typeof value === 'string' && value !== '__CLEAR__'
        && value.trim() && !isAbsolute(value) && definition && fieldSpec(definition).kind === 'file';
      carried.push([field, movedAttachment ? relative(outDir, resolve(fromDir, value)) : value]);
    }
    if (carried.length) rows.push(Object.fromEntries(carried));
  });
  return { rows, archived, differences: { sheet: name, rows: rows.length, added, deprecated } };
}

function archivedHelpRows(help: Worksheet | undefined): ArchivedCell[] {
  const archived: ArchivedCell[] = [];
  let archiveStart: number | undefined;
  help?.eachRow((row, number) => {
    if (row.getCell(1).value === archiveTitle && archiveStart === undefined) archiveStart = number;
    else if (archiveStart !== undefined && number > archiveStart + 1) {
      archived.push([1, 2, 3, 4, 5, 6].map(column => copyValue(row.getCell(column))) as ArchivedCell);
    }
  });
  return archived;
}

export async function upgradeTemplate(from: string, out: string, schema: WorkbookSchema): Promise<TemplateUpgradeResult> {
  const file = resolve(out);
  if (extname(file).toLowerCase() !== '.xlsx') throw new Error('模板输出路径应使用 .xlsx 扩展名。');
  const source = await readWorkbookFile(from);
  const output = await stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (output) {
    const original = await stat(source.file);
    if (original.dev === output.dev && original.ino === output.ino) {
      throw new Error('升级需要新输出路径，源工作簿保持不变。');
    }
  }
  const metadata = new Map<string, TemplateValue>();
  const meta = source.workbook.getWorksheet('meta');
  if (meta?.getCell('A1').value !== 'key' || meta.getCell('B1').value !== 'value') {
    throw new Error('源工作簿的 meta 工作表应使用固定表头 key 和 value。');
  }
  meta.eachRow((row, number) => {
    row.eachCell((cell, column) => {
      if (column > 2 && !isBlank(copyValue(cell))) throw new Error(`meta!${cell.address} 超出元数据的 key/value 两列。`);
    });
    if (number === 1) return;
    const key = copyValue(row.getCell(1));
    const value = copyValue(row.getCell(2));
    if (isBlank(key) && isBlank(value)) return;
    if (typeof key !== 'string' || !['module_id', 'template_version', 'description', 'contract'].includes(key)
      || metadata.has(key)) throw new Error(`meta!A${number} 的元数据键缺失、重复或不受支持。`);
    metadata.set(key, value);
  });
  if (metadata.get('module_id') !== schema.moduleId) throw new Error(`源工作簿应属于模块 ${schema.moduleId}。`);
  const previousVersion = metadata.get('template_version');
  if (typeof previousVersion !== 'number' || !Number.isSafeInteger(previousVersion) || previousVersion < 1 ||
      previousVersion > schema.version) {
    throw new Error(`源模板版本应为不高于目标版本 ${schema.version} 的正整数。`);
  }
  const dataSource = source.workbook.getWorksheet('data');
  if (!dataSource) throw new Error('源工作簿缺少 data 工作表。');
  const definitions = new Map(detailSchemas(schema).map(detail => [detail.sheet, detail.fields]));
  const unknown = source.workbook.worksheets.filter(sheet => !['meta', 'data', 'items', 'help'].includes(sheet.name) && !definitions.has(sheet.name));
  const retired = unknown.filter(sheet => {
    const headers = new Set<unknown>();
    sheet.getRow(1).eachCell(cell => { headers.add(cell.value); });
    return headers.has('case_id') && headers.has('line_no');
  });
  const unrecognized = unknown.filter(sheet => !retired.includes(sheet));
  if (unrecognized.length) throw new Error(`源工作簿包含契约外工作表 ${unrecognized.map(sheet => sheet.name).join('、')}。请先将它们备份到单独工作簿。`);
  const data = migrateSheet('data', dataSource, schema.fields, source.file, file);
  const names = new Set([...definitions.keys(), ...retired.map(sheet => sheet.name)]);
  if (source.workbook.getWorksheet('items')) names.add('items');
  const details = [...names].map(name => migrateSheet(name, source.workbook.getWorksheet(name), definitions.get(name), source.file, file));
  const examples = Object.fromEntries(details.filter(detail => definitions.has(detail.differences.sheet))
    .map(detail => [detail.differences.sheet, detail.rows]));
  const { items, ...namedExamples } = examples;
  const workbook = createTemplate(schema, { rows: data.rows, items, details: namedExamples });
  for (const key of ['description', 'contract']) {
    const value = metadata.get(key);
    if (!isBlank(value)) workbook.getWorksheet('meta')!.addRow([key, value]);
  }
  const archive = [...archivedHelpRows(source.workbook.getWorksheet('help')), ...data.archived, ...details.flatMap(detail => detail.archived)];
  if (archive.length) {
    const help = workbook.getWorksheet('help')!;
    help.addRow([archiveTitle]).font = { bold: true };
    help.addRow(['来源工作表', '原单元格', '用例标识', '明细顺序', '旧字段', '原值']).font = { bold: true };
    for (const entry of archive) {
      const row = help.addRow(entry);
      row.eachCell(cell => {
        if (cell.value instanceof Date) cell.numFmt = 'yyyy-mm-dd hh:mm:ss';
        else if (typeof cell.value === 'string') cell.numFmt = '@';
      });
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  await mkdir(dirname(file), { recursive: true });
  // A sibling staging path resolves relative attachments exactly like the published workbook.
  const staging = join(dirname(file), `.pageseed-upgrade-${randomUUID()}.xlsx`);
  const handle = await open(staging, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(new Uint8Array(buffer));
    } finally {
      await handle.close();
    }
    try {
      await loadWorkbook(staging, schema);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message.replaceAll(staging, file) : '';
      throw new Error(`迁移后的数据未通过新模板校验。请按字段键修正源工作簿后重试。\n${detail}`, { cause });
    }
    await link(staging, file).catch(cause => {
      if ((cause as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(`模板已存在 ${file}。请另选文件名，旧工作簿未写入。`, { cause });
      }
      throw cause;
    });
  } finally {
    await rm(staging, { force: true });
  }
  const sheets = [data.differences, ...details.map(detail => detail.differences)];
  const warnings = sheets.flatMap(({ sheet, added, deprecated }) => [
    ...(added.length ? [`${sheet} 新增空列：${added.join('、')}。`] : []),
    ...(deprecated.length ? [`${sheet} 废弃列：${deprecated.join('、')}。原值保存在 help 页的迁移归档。`] : []),
  ]);
  return { file, previousVersion, version: schema.version, sheets, warnings };
}

export async function checkTemplate(path: string, schema: WorkbookSchema): Promise<TemplateCheckResult> {
  const { workbook } = await readWorkbookFile(path);
  const meta = workbook.getWorksheet('meta');
  let actualVersion: number | string | null = null;
  let actualModule: unknown;
  meta?.eachRow((row) => {
    const key = row.getCell(1).value;
    const value = row.getCell(2).value;
    if (key === 'module_id') actualModule = value;
    if (key === 'template_version') actualVersion = typeof value === 'number' || typeof value === 'string' ? value : null;
  });
  const result: TemplateCheckResult = {
    compatible: true, actualVersion, expectedVersion: schema.version, differences: [], sheets: [],
  };
  function incompatible(message: string) {
    result.compatible = false;
    result.differences.push(message);
  }
  if (actualModule !== schema.moduleId) incompatible(`meta.module_id 应为 ${schema.moduleId}，请使用对应模块的工作簿。`);
  if (actualVersion !== schema.version) {
    incompatible(`模板版本当前为 ${actualVersion ?? '缺失'}，需要 ${schema.version}。请生成新模板并按字段键迁移副本。`);
  }

  const expected: [sheet: string, required: string[], optional: string[]][] = [
    ['meta', ['key', 'value'], []],
    ['data', ['case_id'], ['enabled', ...Object.keys(schema.fields), 'case_name']],
  ];
  for (const { sheet, fields } of detailSchemas(schema)) {
    expected.push([sheet, ['case_id', 'line_no'], ['enabled', ...Object.keys(fields)]]);
  }
  for (const [sheet, required, optional] of expected) {
    const worksheet = workbook.getWorksheet(sheet);
    const expectedColumns = [...required, ...optional];
    const seen = new Set<string>();
    const unexpected: string[] = [];
    worksheet?.getRow(1).eachCell((cell) => {
      const value = cell.value;
      if (typeof value !== 'string' || !expectedColumns.includes(value) || seen.has(value)) {
        unexpected.push((typeof value === 'string' ? `${value} (${cell.address})` : cell.address));
      } else {
        seen.add(value);
      }
    });
    const missing = expectedColumns.filter((column) => !seen.has(column));
    result.sheets.push({ sheet, missing, unexpected });
    if (!worksheet) incompatible(`缺少工作表 ${sheet}。请从生成的模板复制表头。`);
    else if (missing.some((column) => required.includes(column))) incompatible(`${sheet} 缺少必需列 ${missing.filter((column) => required.includes(column)).join('、')}。`);
    const missingOptional = missing.filter((column) => optional.includes(column));
    if (worksheet && missingOptional.length) result.differences.push(`${sheet} 的可选列可补齐 ${missingOptional.join('、')}。`);
    if (unexpected.length) incompatible(`${sheet} 有未知或重复列 ${unexpected.join('、')}，请在副本中核对。`);
  }
  for (const sheet of workbook.worksheets) {
    if (sheet.name !== 'help' && !expected.some(([name]) => sheet.name === name)) {
      incompatible(`工作表 ${sheet.name} 不属于当前契约。请迁移数据后从副本移除。`);
    }
  }
  return result;
}
