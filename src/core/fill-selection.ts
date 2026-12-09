import type { PageModule, PageValues } from './module.ts';
import type { WorkbookCase } from './workbook.ts';

export interface FillSelection {
  only?: readonly string[];
  skip?: readonly string[];
  onlyEmpty?: boolean;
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
  const protectedFields = new Set<string>();
  const selected = Object.entries(data.values).filter(([field]) => {
    if (selection.only && !selection.only.includes(field) || selection.skip?.includes(field)) return false;
    if (selection.onlyEmpty && before && (hasValue(before[field]) ||
      module.fillEffects?.[field]?.some(linked => hasValue(before[linked])))) {
      protectedFields.add(field);
      return false;
    }
    return true;
  });
  const effective = { ...data, values: Object.fromEntries(selected), items: selection.only ? undefined : data.items };
  return { effective, protectedFields };
}

export function shellWord(value: string) {
  return /^[a-zA-Z0-9_./:=,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}
