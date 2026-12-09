import type { PageModule, PageValues } from './module.ts';
import type { WorkbookCase } from './workbook.ts';

export interface FillSelection {
  only?: readonly string[];
  skip?: readonly string[];
  onlyEmpty?: boolean;
}

export interface ProtectedFillFields {
  main: ReadonlySet<string>;
  items: ReadonlyMap<number, ReadonlySet<string>>;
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

export function selectFill(data: WorkbookCase, module: PageModule, selection: FillSelection, before?: PageValues) {
  const main = new Set<string>();
  const protectedItems = new Map<number, Set<string>>();
  const selected = Object.entries(data.values).filter(([field]) => {
    if (selection.only && !selection.only.includes(field) || selection.skip?.includes(field)) return false;
    if (selection.onlyEmpty && before && (hasValue(before[field]) ||
      module.fillEffects?.[field]?.some(linked => hasValue(before[linked])))) {
      main.add(field);
      return false;
    }
    return true;
  });
  let items = selection.only ? undefined : data.items;
  if (selection.onlyEmpty && before && items?.length) {
    if (!before.items) throw new Error('此模块未返回页面明细，不能对明细使用 --only-empty');
    const existing = new Map<number, NonNullable<PageValues['items']>[number]>();
    for (const row of before.items) {
      if (!Number.isSafeInteger(row.line_no) || row.line_no < 1 || existing.has(row.line_no)) {
        throw new Error('页面明细的行号必须为唯一正整数，不能对明细使用 --only-empty');
      }
      existing.set(row.line_no, row);
    }
    items = items.flatMap(item => {
      const row = existing.get(item.lineNo);
      if (!row) return [item];
      const fields = new Set<string>();
      const values = Object.fromEntries(Object.entries(item.values).filter(([field]) => {
        if (!Object.hasOwn(row, field)) throw new Error('页面明细未返回待填字段，不能对明细使用 --only-empty');
        if (!hasValue(row[field])) return true;
        fields.add(field);
        return false;
      }));
      if (fields.size) protectedItems.set(item.lineNo, fields);
      return Object.keys(values).length ? [{ ...item, values }] : [];
    });
  }
  const effective = { ...data, values: Object.fromEntries(selected), items };
  const protectedFields: ProtectedFillFields = { main, items: protectedItems };
  return { effective, protectedFields };
}

export function shellWord(value: string) {
  return /^[a-zA-Z0-9_./:=,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}
