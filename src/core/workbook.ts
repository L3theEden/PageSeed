import { extname, resolve } from 'node:path';
import ExcelJS from 'exceljs';
import type { Cell, CellValue, Worksheet } from 'exceljs';

export type FieldKind = 'text' | 'number' | 'boolean' | 'date' | 'instant';
export type FieldValue = string | number | boolean | null;

export interface WorkbookSchema {
  moduleId: string;
  version: number;
  fields: Readonly<Record<string, FieldKind>>;
}

export interface WorkbookLocation {
  file: string;
  sheet: string;
  row: number;
  field?: string;
  cell?: string;
}

export interface WorkbookCase {
  caseId: string;
  source: WorkbookLocation;
  values: Record<string, FieldValue>;
}

export class WorkbookInputError extends Error {
  readonly source: WorkbookLocation;

  constructor(source: WorkbookLocation, message: string, options?: ErrorOptions) {
    const at = [source.file, source.sheet, `row ${source.row}`, source.field, source.cell];
    super(`${at.filter(Boolean).join(' / ')}: ${message}`, options);
    this.name = 'WorkbookInputError';
    this.source = source;
  }
}

function invalid(file: string, sheet: Worksheet, row: number, message: string, cell?: Cell, field?: string): never {
  throw new WorkbookInputError({
    file,
    sheet: sheet.name,
    row,
    ...(field !== undefined ? { field } : {}),
    ...(cell ? { cell: cell.address } : {}),
  }, message);
}

function readCell(file: string, sheet: Worksheet, row: number, cell: Cell, field: string): CellValue {
  if (cell.isMerged) invalid(file, sheet, row, 'merged cells are not supported in input', cell, field);
  switch (cell.type) {
    case ExcelJS.ValueType.Formula:
      invalid(file, sheet, row, 'formulas are not supported; enter a fixed value', cell, field);
    case ExcelJS.ValueType.Error:
      invalid(file, sheet, row, 'Excel error cell; enter a valid fixed value', cell, field);
    case ExcelJS.ValueType.RichText:
    case ExcelJS.ValueType.Hyperlink:
      invalid(file, sheet, row, 'unsupported cell type; enter a plain value', cell, field);
  }
  return cell.value;
}

function isBlank(value: CellValue): value is undefined | null | '' {
  return value === undefined || value === null || value === '';
}

function isKey(value: CellValue): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function normalizedInstant(value: string): string | undefined {
  const format = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
  if (!format.test(value) || !validDate(value.slice(0, 10)) || value.endsWith('-00:00')) return undefined;
  const parsed = new Date(value);
  if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
}

function readField(file: string, sheet: Worksheet, row: number, cell: Cell, field: string, kind: FieldKind): FieldValue | undefined {
  const value = readCell(file, sheet, row, cell, field);
  if (isBlank(value)) return undefined;
  if (value === '__CLEAR__') return null;

  switch (kind) {
    case 'text':
      if (typeof value === 'string') return /^\\+__CLEAR__$/.test(value) ? value.slice(1) : value;
      return invalid(file, sheet, row, 'expected an Excel text cell; re-enter identifiers as text to preserve leading zeroes', cell, field);
    case 'number':
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      return invalid(file, sheet, row, 'expected an Excel number', cell, field);
    case 'boolean':
      if (typeof value === 'boolean') return value;
      return invalid(file, sheet, row, 'expected an Excel TRUE/FALSE boolean', cell, field);
    case 'date':
      if (typeof value === 'string' && validDate(value)) return value;
      if (value instanceof Date && Number.isFinite(value.getTime())) {
        const iso = value.toISOString();
        const date = iso.slice(0, 10);
        // The Excel 1900 date system includes a fictitious 29 February 1900.
        if (iso.endsWith('T00:00:00.000Z') && validDate(date) && date >= '1900-03-01') return date;
      }
      return invalid(file, sheet, row, 'expected YYYY-MM-DD text or a native Excel date from 1900-03-01 without a time', cell, field);
    case 'instant': {
      const instant = typeof value === 'string' ? normalizedInstant(value) : undefined;
      if (instant !== undefined) return instant;
      return invalid(file, sheet, row, 'expected ISO timestamp text with seconds and a known offset (Z or ±HH:mm)', cell, field);
    }
  }
}

function requiredSheet(workbook: ExcelJS.Workbook, file: string, name: string): Worksheet {
  const sheet = workbook.getWorksheet(name);
  if (!sheet || sheet.name !== name) {
    throw new WorkbookInputError({ file, sheet: name, row: 1 }, 'required worksheet is missing');
  }
  return sheet;
}

function readMeta(file: string, sheet: Worksheet, schema: WorkbookSchema): void {
  const header = sheet.getRow(1);
  for (const [index, field] of ['key', 'value'].entries()) {
    const cell = header.getCell(index + 1);
    if (readCell(file, sheet, 1, cell, field) !== field) {
      invalid(file, sheet, 1, `expected ${field} header`, cell, field);
    }
  }

  const seen = new Set<string>();
  sheet.eachRow((row, rowNumber) => {
    row.eachCell((cell, column) => {
      if (column > 2 && (!isBlank(cell.value) || cell.isMerged)) {
        invalid(file, sheet, rowNumber, 'unexpected meta column', cell, 'meta');
      }
    });
    if (rowNumber === 1) return;

    const keyCell = row.getCell(1);
    const valueCell = row.getCell(2);
    const key = readCell(file, sheet, rowNumber, keyCell, 'key');
    if (isBlank(key) && isBlank(valueCell.value) && !valueCell.isMerged) return;
    if (typeof key !== 'string' || !['module_id', 'template_version', 'description', 'contract'].includes(key)) {
      invalid(file, sheet, rowNumber, 'unknown or missing meta key', keyCell, typeof key === 'string' ? key : 'key');
    }
    if (seen.has(key)) invalid(file, sheet, rowNumber, 'duplicate meta key', keyCell, key);
    seen.add(key);
    const value = readCell(file, sheet, rowNumber, valueCell, key);
    switch (key) {
      case 'module_id':
        if (value !== schema.moduleId) invalid(file, sheet, rowNumber, `expected module ${schema.moduleId}`, valueCell, key);
        break;
      case 'template_version':
        if (value !== schema.version) invalid(file, sheet, rowNumber, `incompatible template version; expected number ${schema.version}`, valueCell, key);
        break;
      default:
        if (!isBlank(value) && typeof value !== 'string') {
          invalid(file, sheet, rowNumber, 'expected a text description or contract reference', valueCell, key);
        }
    }
  });

  for (const key of ['module_id', 'template_version']) {
    if (!seen.has(key)) invalid(file, sheet, 1, `missing meta key ${key}`, undefined, key);
  }
}

function readCases(file: string, sheet: Worksheet, schema: WorkbookSchema): WorkbookCase[] {
  const headers = new Map<number, string>();
  const seenHeaders = new Set<string>();
  let caseColumn: number | undefined;
  sheet.getRow(1).eachCell((cell, column) => {
    const field = readCell(file, sheet, 1, cell, 'header');
    if (isBlank(field)) return;
    if (!isKey(field)) invalid(file, sheet, 1, 'expected a stable text field key', cell, 'header');
    if (field !== 'case_id' && !Object.hasOwn(schema.fields, field)) {
      invalid(file, sheet, 1, 'unknown data column', cell, field);
    }
    if (seenHeaders.has(field)) invalid(file, sheet, 1, 'duplicate column header', cell, field);
    seenHeaders.add(field);
    headers.set(column, field);
    if (field === 'case_id') caseColumn = column;
  });
  if (caseColumn === undefined) invalid(file, sheet, 1, 'missing case_id column', undefined, 'case_id');
  const idColumn = caseColumn;

  const cases: WorkbookCase[] = [];
  const seenIds = new Set<string>();
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    if (!row.hasValues) return;

    const entries: [string, FieldValue][] = [];
    let caseId: string | undefined;
    row.eachCell((cell, column) => {
      const field = headers.get(column);
      if (field === undefined) {
        if (!isBlank(cell.value) || cell.isMerged) invalid(file, sheet, rowNumber, 'data cell has no column header', cell, 'header');
        return;
      }
      if (field === 'case_id') {
        const value = readCell(file, sheet, rowNumber, cell, field);
        if (isBlank(value)) return;
        if (!isKey(value) || value === '__CLEAR__') {
          invalid(file, sheet, rowNumber, 'expected a nonempty case ID stored as text, without surrounding whitespace', cell, field);
        }
        caseId = value;
        return;
      }
      const value = readField(file, sheet, rowNumber, cell, field, schema.fields[field]!);
      if (value !== undefined) entries.push([field, value]);
    });

    if (caseId === undefined && entries.length === 0) return;
    if (caseId === undefined) invalid(file, sheet, rowNumber, 'missing case_id for this data row', row.getCell(idColumn), 'case_id');
    if (seenIds.has(caseId)) invalid(file, sheet, rowNumber, `duplicate case_id ${caseId}`, row.getCell(idColumn), 'case_id');
    seenIds.add(caseId);
    cases.push({ caseId, source: { file, sheet: sheet.name, row: rowNumber }, values: Object.fromEntries(entries) });
  });
  if (cases.length === 0) invalid(file, sheet, 1, 'workbook has no data cases', undefined, 'case_id');
  return cases;
}

export async function loadWorkbook(path: string, schema: WorkbookSchema): Promise<WorkbookCase[]> {
  const file = resolve(path);
  const workbook = new ExcelJS.Workbook();
  const source = { file, sheet: 'workbook', row: 1 };
  if (extname(file).toLowerCase() !== '.xlsx') throw new WorkbookInputError(source, 'expected an .xlsx workbook');
  try {
    await workbook.xlsx.readFile(file);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new WorkbookInputError(source, `cannot read workbook: ${detail}`, { cause });
  }

  const meta = requiredSheet(workbook, file, 'meta');
  const data = requiredSheet(workbook, file, 'data');
  for (const sheet of workbook.worksheets) {
    if (sheet.name === 'items') invalid(file, sheet, 1, 'items is unsupported because this module has no detail-table schema');
    if (!['meta', 'data', 'help'].includes(sheet.name)) invalid(file, sheet, 1, 'unexpected worksheet');
  }
  readMeta(file, meta, schema);
  return readCases(file, data, schema);
}

export function selectCase(cases: WorkbookCase[], caseId: string): WorkbookCase {
  const selected = cases.find((entry) => entry.caseId === caseId);
  if (selected) return selected;

  const first = cases[0];
  if (!first) throw new Error('No workbook cases are available');
  throw new WorkbookInputError({ ...first.source, row: 1, field: 'case_id' }, `case_id ${JSON.stringify(caseId)} not found`);
}
