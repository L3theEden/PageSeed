import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import ExcelJS from 'exceljs';
import type { Worksheet } from 'exceljs';
import { fieldSpec, readWorkbookFile } from './workbook.ts';
import type { FieldKind, WorkbookSchema } from './workbook.ts';

export type TemplateRow = Readonly<Record<string, string | number | boolean | Date | null>>;

export interface TemplateExample {
  rows?: readonly TemplateRow[];
  items?: readonly TemplateRow[];
}

export interface TemplateCheckResult {
  compatible: boolean;
  expectedVersion: number;
  actualVersion: number | string | null;
  differences: string[];
  sheets: { sheet: string; missing: string[]; unexpected: string[] }[];
}

const labels: Record<FieldKind, string> = {
  text: '文本', number: '数字', boolean: '布尔值', date: '日期（YYYY-MM-DD）',
  instant: '带时区的 ISO 时间', enum: '枚举代码', multi: '分号分隔的多选项', file: '附件路径',
};

function styleHeader(sheet: Worksheet) {
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF234563' } };
}

function makeInputSheet(workbook: ExcelJS.Workbook, name: 'data' | 'items', fields: WorkbookSchema['fields'],
  rows: readonly TemplateRow[],
) {
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  const fieldsInOrder = ['case_id', ...(name === 'items' ? ['line_no'] : []), 'enabled',
    ...Object.keys(fields), ...(name === 'data' ? ['case_name'] : [])];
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

export async function initTemplate(path: string, schema: WorkbookSchema, example: TemplateExample = {}): Promise<string> {
  const file = resolve(path);
  if (extname(file).toLowerCase() !== '.xlsx') throw new Error('模板输出路径应使用 .xlsx 扩展名。');
  if (example.items?.length && !schema.items) throw new Error('此模块无明细表契约，无法写入 items 样例。');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'PageSeed';
  const meta = workbook.addWorksheet('meta');
  meta.columns = [{ width: 26 }, { width: 60 }];
  meta.addRows([['key', 'value'], ['module_id', schema.moduleId], ['template_version', schema.version]]);
  styleHeader(meta);
  const data = makeInputSheet(workbook, 'data', schema.fields, example.rows ?? [{ case_id: 'EXAMPLE_001', enabled: true }]);
  const detail = schema.items ? makeInputSheet(workbook, 'items', schema.items.fields, example.items ?? []) : undefined;
  const help = workbook.addWorksheet('help', { views: [{ state: 'frozen', ySplit: 1 }] });
  help.columns = [{ width: 14 }, { width: 23 }, { width: 22 }, { width: 23 }, { width: 18 }, { width: 66 }];
  help.addRows([
    ['工作表', '字段', '名称', '类型', '造数必填', '说明'],
    ['data / items', 'case_id', '用例标识', '文本', '是', '保持唯一，编号含前导零时必须以文本输入。'],
    ['data / items', 'enabled', '启用', '布尔值', '否', '留空默认为启用。FALSE 将该行保留为草稿。'],
    ...(detail ? [['items', 'line_no', '明细顺序', '正整数', '是', '同一用例下不可重复。']] : []),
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
  if (detail && schema.items) describeSheet(detail, schema.items.fields);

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
  if (schema.items) expected.push(['items', ['case_id', 'line_no'], ['enabled', ...Object.keys(schema.items.fields)]]);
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
