import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import ExcelJS from 'exceljs';
import type { Cell, Row, Worksheet } from 'exceljs';
import JSZip from 'jszip';
import { createRedactor } from './redact.ts';
import { assertVisibleWorkbookText, fieldSpec, isBlank, parseField, resolveOptions } from './workbook-fields.ts';
import type { CellInput, Fields, FieldValue, TypedValues, WorkbookOptions } from './workbook-fields.ts';

export { fieldSpec } from './workbook-fields.ts';
export type { FieldDefinition, FieldKind, FieldOption, FieldValue, WorkbookOptions } from './workbook-fields.ts';

export type CaseValidationMode = 'validate' | 'fill' | 'seed';

export interface CaseValidationIssue {
  sheet?: string;
  lineNo?: number;
  field?: string;
  message: string;
}

export interface DetailSchema {
  fields: Fields;
  label?: string;
}

export interface WorkbookDetailSchema extends DetailSchema {
  key: string;
  sheet: string;
  isLegacyItems: boolean;
}

export interface WorkbookSchema {
  moduleId: string;
  version: number;
  fields: Fields;
  items?: DetailSchema;
  details?: Readonly<Record<string, DetailSchema>>;
  validateCase?(row: WorkbookCase, context: { mode: CaseValidationMode }): readonly CaseValidationIssue[];
}

export interface WorkbookLocation {
  file: string;
  sheet: string;
  row: number;
  field?: string;
  cell?: string;
  override?: true;
}

export interface WorkbookItem {
  lineNo: number;
  source: WorkbookLocation;
  values: Partial<Record<string, FieldValue>>;
}

export interface WorkbookCase {
  caseId: string;
  caseName?: string;
  source: WorkbookLocation;
  values: Partial<Record<string, FieldValue>>;
  items?: WorkbookItem[];
  details?: Record<string, WorkbookItem[]>;
}

type TypedWorkbookItem<F extends Fields> = Omit<WorkbookItem, 'values'> & { values: TypedValues<F> };

export type TypedWorkbookCase<S extends WorkbookSchema> = Omit<WorkbookCase, 'values' | 'items' | 'details'> & {
  values: TypedValues<S['fields']>;
  items?: TypedWorkbookItem<NonNullable<S['items']>['fields']>[];
  details?: 'details' extends keyof S
    ? { [K in keyof NonNullable<S['details']>]: TypedWorkbookItem<NonNullable<S['details']>[K]['fields']>[] }
    : undefined;
};

export function defineWorkbookSchema<const S extends Omit<WorkbookSchema, 'validateCase'>>(
  schema: S,
  validateCase?: (row: TypedWorkbookCase<S>, context: { mode: CaseValidationMode }) => readonly CaseValidationIssue[],
): S & { validateCase?: WorkbookSchema['validateCase'] } {
  return validateCase ? { ...schema, validateCase: validateCase as WorkbookSchema['validateCase'] } : schema;
}

export function detailSchemas(schema: WorkbookSchema): WorkbookDetailSchema[] {
  const reserved = new Set(['meta', 'data', 'help', 'items', 'history']);
  const seen = new Set<string>();
  const details: WorkbookDetailSchema[] = schema.items ? [{
    fields: schema.items.fields, label: schema.items.label, key: 'items', sheet: 'items', isLegacyItems: true,
  }] : [];
  for (const [name, { fields, label }] of Object.entries(schema.details ?? {})) {
    const folded = name.toLowerCase();
    if (!name || name.length > 31 || name.trim() !== name || name.startsWith("'") || name.endsWith("'") ||
        /[\\/*?:[\]\u0000-\u001f]/u.test(name) || reserved.has(folded) || seen.has(folded)) {
      throw new Error(`模块 ${schema.moduleId} 的明细表名称无效或重复 ${JSON.stringify(name)}。请使用不同的有效 Excel 工作表名。`);
    }
    seen.add(folded);
    details.push({ key: name, sheet: name, isLegacyItems: false, label, fields });
  }
  return details;
}

export function workbookDetailRows(row: WorkbookCase, detail: WorkbookDetailSchema): WorkbookItem[] | undefined {
  if (detail.isLegacyItems) return row.items;
  return row.details && Object.hasOwn(row.details, detail.key) ? row.details[detail.key] : undefined;
}

export class WorkbookInputError extends Error {
  readonly source: WorkbookLocation;

  constructor(source: WorkbookLocation, message: string, options?: ErrorOptions) {
    const at = [source.file, source.sheet, `第 ${source.row} 行`, source.field, source.cell];
    super(`${at.filter(Boolean).join(' / ')}：${message}`, options);
    this.name = 'WorkbookInputError';
    this.source = source;
  }
}

export class WorkbookValidationError extends WorkbookInputError {
  readonly issues: readonly WorkbookInputError[];

  constructor(first: WorkbookInputError, rest: WorkbookInputError[]) {
    super(first.source, first.message);
    this.name = 'WorkbookValidationError';
    this.issues = [first, ...rest];
    this.message = `工作簿有 ${this.issues.length} 项需修正：\n${this.issues.map((issue, i) => `${i + 1}. ${issue.message}`).join('\n')}`;
  }
}

function isKey(value: CellInput): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value && value !== '__CLEAR__';
}

function readCell(cell: Cell): CellInput {
  if (cell.isMerged) throw new Error('请取消合并单元格，并逐行填写输入。');
  switch (cell.type) {
    case ExcelJS.ValueType.Formula:
      throw new Error('不支持公式。请复制该单元格后选择性粘贴为值。');
    case ExcelJS.ValueType.Error:
      throw new Error('Excel 单元格含错误。请修正后输入有效的固定值。');
    case ExcelJS.ValueType.RichText:
      throw new Error('不支持富文本格式。请将内容经纯文本编辑器中转后重新粘贴。');
    case ExcelJS.ValueType.Hyperlink:
      throw new Error('不支持超链接对象。请在 Excel 中删除超链接，保留文本后重试。');
    default: {
      const value = cell.value;
      if (typeof value === 'object' && value !== null && !(value instanceof Date)) {
        throw new Error('单元格类型不受支持。请粘贴为纯文本或固定值。');
      }
      if (typeof value === 'string') assertVisibleWorkbookText(value);
      return value;
    }
  }
}

class InputIssues {
  readonly file: string;
  readonly all: WorkbookInputError[] = [];

  constructor(file: string) {
    this.file = file;
  }

  add(sheet: string, row: number, message: string, field?: string, cell?: Cell) {
    this.all.push(new WorkbookInputError({ file: this.file, sheet, row, field, cell: cell?.address }, message));
  }

  check<T>(sheet: string, row: number, field: string, cell: Cell, fn: () => T): T | undefined {
    try {
      return fn();
    } catch (cause) {
      this.add(sheet, row, cause instanceof Error ? cause.message : String(cause), field, cell);
    }
  }

  throwIfAny() {
    const [first, ...rest] = this.all;
    if (first) throw new WorkbookValidationError(first, rest);
  }
}

function readMeta(sheet: Worksheet, schema: WorkbookSchema, issues: InputIssues): void {
  const header = sheet.getRow(1);
  for (const [index, field] of ['key', 'value'].entries()) {
    const cell = header.getCell(index + 1);
    issues.check(sheet.name, 1, field, cell, () => {
      if (readCell(cell) !== field) throw new Error(`第一行应使用固定表头 ${field}。`);
    });
  }

  const seen = new Set<string>();
  sheet.eachRow((row, rowNumber) => {
    row.eachCell((cell, column) => {
      if (column > 2 && (!isBlank(cell.value) || cell.isMerged)) {
        issues.add(sheet.name, rowNumber, 'meta 只接受 key 与 value 两列。请移除多余内容。', 'meta', cell);
      }
    });
    if (rowNumber === 1) return;

    const keyCell = row.getCell(1);
    const valueCell = row.getCell(2);
    if (isBlank(keyCell.value) && isBlank(valueCell.value) && !keyCell.isMerged && !valueCell.isMerged) return;
    const key = issues.check(sheet.name, rowNumber, 'key', keyCell, () => readCell(keyCell));
    if (typeof key !== 'string' || !['module_id', 'template_version', 'description', 'contract'].includes(key)) {
      if (key !== undefined) issues.add(sheet.name, rowNumber, 'meta 键缺失或不受支持。请按模板填写。', 'key', keyCell);
      return;
    }
    if (seen.has(key)) issues.add(sheet.name, rowNumber, 'meta 键重复。请仅保留一条。', key, keyCell);
    seen.add(key);
    issues.check(sheet.name, rowNumber, key, valueCell, () => {
      const value = readCell(valueCell);
      switch (key) {
        case 'module_id':
          if (value !== schema.moduleId) throw new Error(`该模板应属于模块 ${schema.moduleId}。请核对所选模块与文件。`);
          break;
        case 'template_version':
          if (value !== schema.version) throw new Error(`模板版本不兼容，应为数字 ${schema.version}。请运行 ps template check 查看改动。`);
          break;
        default:
          if (!isBlank(value) && typeof value !== 'string') throw new Error('说明与契约引用应为文本。');
      }
    });
  });
  for (const key of ['module_id', 'template_version']) {
    if (!seen.has(key)) issues.add(sheet.name, 1, `缺少必填 meta 键 ${key}。请参照模板补齐。`, key);
  }
}

type ColumnMap = Map<number, string>;

function readColumns(sheet: Worksheet, fields: Fields, required: readonly string[], optional: readonly string[],
  issues: InputIssues,
): ColumnMap {
  const columns: ColumnMap = new Map();
  const seen = new Set<string>();
  sheet.getRow(1).eachCell((cell, column) => {
    const field = issues.check(sheet.name, 1, 'header', cell, () => readCell(cell));
    if (isBlank(field)) return;
    if (!isKey(field)) {
      issues.add(sheet.name, 1, '表头应为稳定文本键，且首尾无空格。请从模板复制正确名称。', 'header', cell);
      return;
    }
    if (!required.includes(field) && !optional.includes(field) && !Object.hasOwn(fields, field)) {
      issues.add(sheet.name, 1, '列名不在该模块的模板内。请核对列名，或将该列移至其他工作簿。', field, cell);
    } else if (seen.has(field)) {
      issues.add(sheet.name, 1, '表头重复。请只保留一列。', field, cell);
    } else {
      columns.set(column, field);
      seen.add(field);
    }
  });
  for (const field of required) {
    if (!seen.has(field)) issues.add(sheet.name, 1, `缺少必填列 ${field}。请从模块模板复制该列。`, field);
  }
  return columns;
}

interface RawRow {
  caseId: string;
  caseName?: string;
  lineNo?: number;
  source: WorkbookLocation;
  values: WorkbookCase['values'];
  caseCell: Cell;
  lineCell?: Cell;
}

function caseKey(row: Row, cell: Cell, sheet: string, issues: InputIssues, value: CellInput): string | undefined {
  return issues.check(sheet, row.number, 'case_id', cell, () => {
    if (isBlank(value)) throw new Error('数据行缺少 case_id。请填写唯一的文本标识。');
    if (!isKey(value)) throw new Error('case_id 应为非空文本，且首尾无空格。请将列设为文本后重新键入。');
    return value;
  });
}

function readRows(sheet: Worksheet, fields: Fields, issues: InputIssues, options: ReturnType<typeof resolveOptions>,
  detail: boolean, disabledParents: Set<string>,
): RawRow[] {
  const required = detail ? ['case_id', 'line_no'] : ['case_id'];
  const optional = detail ? ['enabled'] : ['enabled', 'case_name'];
  const columns = readColumns(sheet, fields, required, optional, issues);
  const byKey = new Map([...columns].map(([index, field]) => [field, index]));
  const rows: RawRow[] = [];
  let rowCount = 0;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || !row.hasValues) return;
    const primitive = new Map<string, { cell: Cell; value: CellInput }>();
    let hasInput = false;
    row.eachCell((cell, column) => {
      if (isBlank(cell.value) && !cell.isMerged) return;
      const field = columns.get(column);
      if (!field) {
        if (isBlank(sheet.getRow(1).getCell(column).value) && (!isBlank(cell.value) || cell.isMerged)) {
          issues.add(sheet.name, rowNumber, '该单元格没有列标题。请补齐表头或移除内容。', 'header', cell);
        }
        return;
      }
      hasInput = true;
      const value = issues.check(sheet.name, rowNumber, field, cell, () => readCell(cell));
      primitive.set(field, { cell, value });
    });
    if (!hasInput) return;
    rowCount++;
    const key = primitive.get('case_id')?.value;
    // Disabled parents suppress business validation, while native Excel cell restrictions still apply.
    if (detail && typeof key === 'string' && disabledParents.has(key)) return;
    const enabled = primitive.get('enabled');
    if (enabled && !isBlank(enabled.value) && typeof enabled.value !== 'boolean') {
      issues.add(sheet.name, rowNumber, 'enabled 应为 Excel 布尔值 TRUE/FALSE，或留空。', 'enabled', enabled.cell);
    }

    if (enabled?.value === false) {
      if (!detail && isKey(key)) disabledParents.add(key);
      return;
    }

    const name = primitive.get('case_name');
    if (name && !isBlank(name.value) && typeof name.value !== 'string') {
      issues.add(sheet.name, rowNumber, 'case_name 应为纯文本或留空。请使用文本格式重新键入。', 'case_name', name.cell);
    }
    const caseName = typeof name?.value === 'string' ? name.value : undefined;
    const entries: [string, FieldValue][] = [];
    for (const [field, { cell, value }] of primitive) {
      if (required.includes(field) || optional.includes(field)) continue;
      const definition = fields[field];
      if (!Object.hasOwn(fields, field) || definition === undefined) continue;
      const parsed = issues.check(sheet.name, rowNumber, field, cell, () => parseField(value, definition, issues.file, options));
      if (parsed !== undefined) entries.push([field, parsed]);
    }

    const idIndex = byKey.get('case_id');
    if (idIndex === undefined) return;
    const caseCell = row.getCell(idIndex);
    // A nonempty cell returning undefined was already flagged as an unsupported cell type.
    const caseId = key === undefined && !isBlank(caseCell.value) ? undefined : caseKey(row, caseCell, sheet.name, issues, key);
    let lineNo: number | undefined;
    const lineIndex = byKey.get('line_no');
    const lineCell = lineIndex === undefined ? undefined : row.getCell(lineIndex);
    if (detail && lineCell) {
      const value = primitive.get('line_no')?.value;
      if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
        lineNo = value;
      } else if (value !== undefined || isBlank(lineCell.value)) {
        issues.add(sheet.name, rowNumber, 'line_no 应为正整数。请用不同的行号为同一用例下的明细排序。', 'line_no', lineCell);
      }
    }
    if (caseId && (!detail || lineNo !== undefined)) {
      rows.push({ caseId, caseName, lineNo, source: { file: issues.file, sheet: sheet.name, row: rowNumber },
        values: Object.fromEntries(entries), caseCell, lineCell });
    }
  });
  if (!detail && rowCount === 0) issues.add(sheet.name, 1, '工作簿没有数据行。请先在 data 中填写至少一个用例。', 'case_id');
  return rows;
}

const legacyNumbersSheet = 'xl/worksheets/sheet.xml';

async function normalizeLegacyNumbersPart(bytes: Buffer): Promise<Buffer> {
  // ZIP member names are uncompressed. Avoid reparsing ordinary Excel and WPS workbooks.
  if (!bytes.includes(legacyNumbersSheet)) return bytes;
  const archive = await JSZip.loadAsync(bytes);
  const legacy = archive.file(legacyNumbersSheet);
  if (!legacy) return bytes;
  const relationshipsPath = 'xl/_rels/workbook.xml.rels';
  const typesPath = '[Content_Types].xml';
  const [relationships, types] = await Promise.all([
    archive.file(relationshipsPath)?.async('string'), archive.file(typesPath)?.async('string'),
  ]);
  if (!relationships || !types) throw new Error('Apple Numbers 导出缺少工作表关系或类型声明。');
  const sheetPart = (suffix: string) => `xl/worksheets/sheet${suffix}.xml`;
  const sheetRelationships = (suffix: string) => `xl/worksheets/_rels/sheet${suffix}.xml.rels`;
  let index = 1;
  while (archive.file(sheetPart(String(index))) || archive.file(sheetRelationships(String(index)))) index++;
  const suffix = String(index);
  const targetName = `sheet${suffix}.xml`;
  const normalizedRelationships = relationships.replace(
    /(\bTarget\s*=\s*)(["'])(?:\/xl\/|\.\/)?worksheets\/sheet\.xml\2/gu,
    (_whole, prefix: string, quote: string) => `${prefix}${quote}worksheets/${targetName}${quote}`,
  );
  const normalizedTypes = types.replace(
    /(\bPartName\s*=\s*(["'])\/xl\/worksheets\/)sheet\.xml\2/gu,
    (_whole, prefix: string, quote: string) => `${prefix}${targetName}${quote}`,
  );
  if (normalizedRelationships === relationships || normalizedTypes === types) {
    throw new Error('无法识别 Apple Numbers 导出的旧版工作表关系。');
  }
  archive.file(sheetPart(suffix), await legacy.async('uint8array'));
  archive.remove(legacyNumbersSheet);
  const related = archive.file(sheetRelationships(''));
  if (related) {
    archive.file(sheetRelationships(suffix), await related.async('uint8array'));
    archive.remove(sheetRelationships(''));
  }
  archive.file(relationshipsPath, normalizedRelationships);
  archive.file(typesPath, normalizedTypes);
  return archive.generateAsync({ type: 'nodebuffer' });
}

async function normalizeMixedTextRuns(bytes: Buffer): Promise<Buffer | undefined> {
  const archive = await JSZip.loadAsync(bytes);
  let repaired = false;
  for (const name of Object.keys(archive.files)) {
    if (name !== 'xl/sharedStrings.xml' && !/^xl\/worksheets\/sheet\d+\.xml$/u.test(name)) continue;
    const entry = archive.file(name);
    if (!entry) continue;
    const xml = await entry.async('string');
    // ExcelJS #3079: model a leading plain text node as a run without changing its XML payload.
    const normalized = xml.replace(
      /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|(<(?:si|is)(?:\s[^>]*)?>\s*)(<t(?:\s[^>]*?)?\s*\/>|<t(?:\s[^>]*)?>[^<]*<\/t\s*>)(?=\s*<r(?:[\s/>]))/gu,
      (token, container: string | undefined, text: string | undefined) =>
        text === undefined ? token : `${container}<r>${text}</r>`,
    );
    if (normalized === xml) continue;
    archive.file(name, normalized);
    repaired = true;
  }
  return repaired ? archive.generateAsync({ type: 'nodebuffer' }) : undefined;
}

async function parseWorkbook(bytes: Buffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Uint8Array.from(bytes).buffer);
  return workbook;
}

export async function readWorkbookFile(path: string): Promise<{ file: string; workbook: ExcelJS.Workbook }> {
  const file = resolve(path);
  const source = { file, sheet: 'workbook', row: 1 };
  if (extname(file).toLowerCase() !== '.xlsx') throw new WorkbookInputError(source, '请使用 .xlsx 工作簿。');
  try {
    const bytes = await normalizeLegacyNumbersPart(await readFile(file));
    try {
      return { file, workbook: await parseWorkbook(bytes) };
    } catch (cause) {
      if (!(cause instanceof TypeError) || !cause.message.startsWith("Cannot create property 'richText' on string '")) throw cause;
      const repaired = await normalizeMixedTextRuns(bytes);
      if (!repaired) throw cause;
      return { file, workbook: await parseWorkbook(repaired) };
    }
  } catch (cause) {
    throw new WorkbookInputError(source, '无法读取工作簿。请检查文件位置，确认它是可打开的 XLSX 文件。', { cause });
  }
}

export async function loadWorkbook<S extends WorkbookSchema>(path: string, schema: S, options: WorkbookOptions = {}):
  Promise<TypedWorkbookCase<S>[]> {
  const details = detailSchemas(schema);
  const namedDetails = details.filter(detail => !detail.isLegacyItems);
  const { file, workbook } = await readWorkbookFile(path);
  const issues = new InputIssues(file);
  const resolution = resolveOptions(options);
  const relevantSheets = ['meta', 'data', 'help', ...details.map(detail => detail.sheet)];
  for (const sheet of workbook.worksheets) {
    if (relevantSheets.includes(sheet.name)) continue;
    const message = sheet.name === 'items'
      ? '该模块没有明细表契约。请移除 items 或使用支持明细的模板。'
      : '工作表不在模板中。请核对名称，或将其移至其他工作簿。';
    issues.add(sheet.name, 1, message);
  }
  const meta = workbook.getWorksheet('meta');
  if (meta?.name === 'meta') readMeta(meta, schema, issues);
  else issues.add('meta', 1, '缺少 meta 工作表。请从模块模板复制。');
  const data = workbook.getWorksheet('data');
  const cases = new Map<string, WorkbookCase>();
  const disabledParents = new Set<string>();
  if (data?.name === 'data') {
    for (const { caseId, caseName, source, values, caseCell } of readRows(data, schema.fields, issues, resolution, false, disabledParents)) {
      if (cases.has(caseId)) {
        issues.add(data.name, source.row, `case_id 重复。首次出现于第 ${cases.get(caseId)?.source.row} 行，请为用例使用唯一标识。`, 'case_id', caseCell);
      } else {
        cases.set(caseId, { caseId, ...(caseName === undefined ? {} : { caseName }), source, values,
          ...(schema.items ? { items: [] } : {}),
          ...(namedDetails.length ? { details: Object.fromEntries(namedDetails.map(({ key }) => [key, []])) } : {}),
        });
      }
    }
  } else {
    issues.add('data', 1, '缺少 data 工作表。请从模块模板复制。');
  }
  for (const id of cases.keys()) disabledParents.delete(id);

  for (const detail of details) {
    const sheet = workbook.getWorksheet(detail.sheet);
    if (!sheet || sheet.name !== detail.sheet) {
      issues.add(detail.sheet, 1, `缺少 ${detail.sheet} 明细表。请从模块模板复制。`);
      continue;
    }
    const seenByCase = new Map<string, Set<number>>();
    for (const { caseId, lineNo, source, values, caseCell, lineCell } of
      readRows(sheet, detail.fields, issues, resolution, true, disabledParents)) {
      const parent = cases.get(caseId);
      const items = parent && workbookDetailRows(parent, detail);
      if (!items) {
        issues.add(sheet.name, source.row, '明细缺少关联的 data 用例。请为 case_id 使用主表已存在的标识。', 'case_id', caseCell);
        continue;
      }
      if (lineNo === undefined) continue;
      const seen = seenByCase.get(caseId) ?? new Set<number>();
      if (seen.has(lineNo)) {
        issues.add(sheet.name, source.row, '同一用例的 line_no 重复。请为其明细使用不同的行号。', 'line_no', lineCell);
      } else {
        seen.add(lineNo);
        seenByCase.set(caseId, seen);
        items.push({ lineNo, source, values });
      }
    }
    for (const entry of cases.values()) workbookDetailRows(entry, detail)?.sort((a, b) => a.lineNo - b.lineNo);
  }
  issues.throwIfAny();
  return [...cases.values()] as TypedWorkbookCase<S>[];
}

export function selectCase<T extends WorkbookCase>(cases: readonly T[], caseId: string): T {
  const selected = cases.find((entry) => entry.caseId === caseId);
  if (selected) return selected;
  const first = cases[0];
  const message = `找不到已启用的 case_id ${JSON.stringify(caseId)}。请用 ps cases 查看可用用例。`;
  if (first) throw new WorkbookInputError({ ...first.source, row: 1, field: 'case_id' }, message);
  throw new Error(message);
}

export function applyOverrides<T extends WorkbookCase>(row: T, schema: WorkbookSchema,
  assignments: readonly string[], options: WorkbookOptions = {}): T {
  if (!assignments.length) return row;
  const values = { ...row.values };
  const issues: WorkbookInputError[] = [];
  const resolution = resolveOptions(options);
  for (const assignment of assignments) {
    const equals = assignment.indexOf('=');
    const field = equals > 0 ? assignment.slice(0, equals) : undefined;
    const source = { ...row.source, sheet: '--set', field, override: true } as const;
    const definition = field && Object.hasOwn(schema.fields, field) ? schema.fields[field] : undefined;
    if (!field || !definition || equals === assignment.length - 1) {
      issues.push(new WorkbookInputError(source, '请输入 --set 字段=值，字段需为模块主表的已知字段。用 __CLEAR__ 表示显式清空。'));
      continue;
    }
    try {
      values[field] = parseField(assignment.slice(equals + 1), definition, row.source.file, resolution, true);
    } catch (cause) {
      issues.push(new WorkbookInputError(source, cause instanceof Error ? cause.message : String(cause), { cause }));
    }
  }
  const [first, ...rest] = issues;
  if (first) throw new WorkbookValidationError(first, rest);
  return { ...row, values };
}

function seedInputIssues(row: WorkbookCase, schema: WorkbookSchema, details = detailSchemas(schema)) {
  const failures: WorkbookInputError[] = [];
  const validate = (entry: Pick<WorkbookCase, 'values' | 'source'>, fields: Fields) => {
    for (const [field, definition] of Object.entries(fields)) {
      const value = entry.values[field];
      if (fieldSpec(definition).requiredForSeed && (value == null || value === '' || (Array.isArray(value) && !value.length))) {
        failures.push(new WorkbookInputError({ ...entry.source, field }, '造数需要该字段。请在工作簿或运行参数中提供有效值。'));
      }
    }
  };
  validate(row, schema.fields);
  for (const detail of details) {
    for (const item of workbookDetailRows(row, detail) ?? []) validate(item, detail.fields);
  }
  return failures;
}

export function assertSeedInput(row: WorkbookCase, schema: WorkbookSchema) {
  const [first, ...rest] = seedInputIssues(row, schema);
  if (first) throw new WorkbookValidationError(first, rest);
}

export function isSensitiveWorkbookField(schema: WorkbookSchema, { sheet, field, override }: WorkbookLocation): boolean {
  if (!field) return false;
  const fields = sheet === 'data' || override ? schema.fields : detailSchemas(schema).find(detail => detail.sheet === sheet)?.fields;
  const definition = fields && Object.hasOwn(fields, field) ? fields[field] : undefined;
  return definition !== undefined && (fieldSpec(definition).sensitive === true || fieldSpec(definition).kind === 'file');
}

export const sensitiveFieldIssue = '敏感字段校验未通过，请按工作簿说明核查。';

function validationLocation(row: WorkbookCase, { sheet = 'data', lineNo, field }: CaseValidationIssue,
  details: readonly WorkbookDetailSchema[]): WorkbookLocation {
  if (sheet === 'data') return { ...row.source, field };
  const detail = details.find(entry => entry.sheet === sheet);
  const items = detail && workbookDetailRows(row, detail);
  const item = lineNo === undefined ? undefined : items?.find(entry => entry.lineNo === lineNo);
  return { ...(item?.source ?? { file: row.source.file, sheet, row: 1 }), field };
}

export function assertCaseValid(row: WorkbookCase, schema: WorkbookSchema, mode: CaseValidationMode): void {
  const details = detailSchemas(schema);
  const failures = mode === 'seed' ? seedInputIssues(row, schema, details) : [];
  if (schema.validateCase) {
    const redactor = createRedactor(schema);
    redactor.collect(row);
    try {
      const issues = schema.validateCase(row, { mode }).map(issue => {
        const source = validationLocation(row, issue, details);
        const message = isSensitiveWorkbookField(schema, source) ? sensitiveFieldIssue : redactor.redact(issue.message);
        return new WorkbookInputError({ ...source, file: redactor.redact(source.file), sheet: redactor.redact(source.sheet),
          field: redactor.redact(source.field), cell: redactor.redact(source.cell) }, message);
      });
      failures.push(...issues);
    } catch {
      failures.push(new WorkbookInputError(row.source, '模块条件校验未完成。请检查校验规则。'));
    }
  }
  const [first, ...rest] = failures;
  if (first) throw new WorkbookValidationError(first, rest);
}
