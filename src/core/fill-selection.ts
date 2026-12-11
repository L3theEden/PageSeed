import { pageDetailRows } from './module.ts';
import type { PageDetailRow, PageModule, PageValues } from './module.ts';
import { detailSchemas, workbookDetailRows } from './workbook.ts';
import type { WorkbookCase, WorkbookItem } from './workbook.ts';

export interface FillSelection {
  only?: readonly string[];
  skip?: readonly string[];
  onlyEmpty?: boolean;
}

type ProtectedDetailRows = ReadonlyMap<number, ReadonlySet<string>>;

export interface ProtectedFillFields {
  main: ReadonlySet<string>;
  items: ProtectedDetailRows;
  details: ReadonlyMap<string, ProtectedDetailRows>;
}

export function checkSelection(module: PageModule, selection: FillSelection) {
  if (selection.only && selection.skip) throw new Error('--only 和 --skip 只能选一个');
  for (const key of selection.only ?? selection.skip ?? []) {
    if (!Object.hasOwn(module.schema.fields, key)) throw new Error(`模块 ${module.schema.moduleId} 没有主表字段 ${key}`);
  }
  if (selection.onlyEmpty && !module.readValues) throw new Error('此模块无法读取页面实值，不能使用 --only-empty');
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '' && (!Array.isArray(value) || value.length > 0);
}

function protectDetailRows(items: readonly WorkbookItem[], pageRows: readonly PageDetailRow[] | undefined, label: string) {
  if (!pageRows) throw new Error(`此模块未返回页面明细${label}，不能对明细使用 --only-empty`);
  const existing = new Map<number, PageDetailRow>();
  for (const row of pageRows) {
    if (!Number.isSafeInteger(row.line_no) || row.line_no < 1 || existing.has(row.line_no)) {
      throw new Error(`页面明细${label}的行号必须为唯一正整数，不能对明细使用 --only-empty`);
    }
    existing.set(row.line_no, row);
  }
  const protectedRows = new Map<number, ReadonlySet<string>>();
  const rows = items.flatMap(item => {
    const row = existing.get(item.lineNo);
    if (!row) return [item];
    const fields = new Set<string>();
    const values = Object.fromEntries(Object.entries(item.values).filter(([field]) => {
      if (!Object.hasOwn(row, field)) throw new Error(`页面明细${label}未返回待填字段，不能对明细使用 --only-empty`);
      if (!hasValue(row[field])) return true;
      fields.add(field);
      return false;
    }));
    if (fields.size) protectedRows.set(item.lineNo, fields);
    return Object.keys(values).length ? [{ ...item, values }] : [];
  });
  return { rows, protectedRows };
}

export function selectFill(data: WorkbookCase, module: PageModule, selection: FillSelection, before?: PageValues) {
  const main = new Set<string>();
  const selected = Object.entries(data.values).filter(([field]) => {
    if (selection.only && !selection.only.includes(field) || selection.skip?.includes(field)) return false;
    if (selection.onlyEmpty && before && (hasValue(before[field]) ||
      module.fillEffects?.[field]?.some(linked => hasValue(before[linked])))) {
      main.add(field);
      return false;
    }
    return true;
  });
  const effective: WorkbookCase = { ...data, values: Object.fromEntries(selected) };
  let protectedItems: ProtectedDetailRows = new Map();
  const protectedDetails = new Map<string, ProtectedDetailRows>();
  if (selection.only) {
    effective.items = undefined;
    effective.details = undefined;
  } else if (selection.onlyEmpty && before) {
    if (data.details) effective.details = { ...data.details };
    for (const detail of detailSchemas(module.schema)) {
      const input = workbookDetailRows(data, detail);
      if (!input?.length) continue;
      const { rows, protectedRows } = protectDetailRows(input, pageDetailRows(before, detail),
        detail.isLegacyItems ? '' : `「${detail.sheet}」`);
      if (detail.isLegacyItems) {
        effective.items = rows;
        protectedItems = protectedRows;
      } else {
        effective.details![detail.key] = rows;
        protectedDetails.set(detail.key, protectedRows);
      }
    }
  }
  const protectedFields: ProtectedFillFields = { main, items: protectedItems, details: protectedDetails };
  return { effective, protectedFields };
}

export function shellWord(value: string) {
  return /^[a-zA-Z0-9_./:=,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}
