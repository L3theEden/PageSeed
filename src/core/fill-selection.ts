import { pageDetailRows } from './module.ts';
import type { PageDetailRow, PageModule, PageValues } from './module.ts';
import { detailSchemas, workbookDetailRows } from './workbook.ts';
import type { WorkbookCase, WorkbookDetailSchema, WorkbookItem } from './workbook.ts';

export class FillProtectionError extends Error {}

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
  if (selection.only && selection.skip) throw new FillProtectionError('--only 和 --skip 只能选一个');
  for (const key of selection.only ?? selection.skip ?? []) {
    if (!Object.hasOwn(module.schema.fields, key)) throw new FillProtectionError(`模块 ${module.schema.moduleId} 没有主表字段 ${key}`);
    if (module.contextFields?.includes(key)) throw new FillProtectionError(`定位字段 data.${key} 不可用于 --only 或 --skip`);
  }
  if (selection.onlyEmpty && !module.readValues) throw new FillProtectionError('此模块无法读取页面实值，不能使用 --only-empty');
  if ((module.contextFields?.length || module.detailContextFields) && !module.readValues) {
    throw new FillProtectionError('定位字段需要 readValues 核对页面对象');
  }
  const sheets = detailSchemas(module.schema);
  for (const [name, keys] of Object.entries(module.detailContextFields ?? {})) {
    const sheet = sheets.find(detail => detail.key === name);
    if (!sheet || !keys.length || new Set(keys).size !== keys.length || keys.some(key => !Object.hasOwn(sheet.fields, key))) {
      throw new FillProtectionError(`请核对 ${name} 的 detailContextFields 定位列声明`);
    }
  }
}

export function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '' && (!Array.isArray(value) || value.length > 0);
}

function identity(values: Record<string, unknown>, keys: readonly string[], at: string) {
  return JSON.stringify(keys.map(key => {
    const value = values[key];
    if (!Object.hasOwn(values, key) || !hasValue(value) ||
        !(typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value))) {
      throw new FillProtectionError(`${at}.${key} 无法确认定位字段`);
    }
    return value;
  }));
}

function indexRows(detail: WorkbookDetailSchema, rows: readonly PageDetailRow[] | undefined,
  keys: readonly string[], input: readonly WorkbookItem[]) {
  const label = detail.isLegacyItems ? '' : `「${detail.sheet}」`;
  if (!rows) throw new FillProtectionError(`此模块未返回页面明细${label}，不能对明细使用 --only-empty`);
  const existing = new Map<number, PageDetailRow>();
  const positions = new Map<string, number>();
  for (const row of rows) {
    const n = row.line_no;
    if (!Number.isSafeInteger(n) || n < 1 || existing.has(n)) {
      throw new FillProtectionError(`页面明细${label}的行号必须为唯一正整数（${detail.key}[${n}].line_no）`);
    }
    existing.set(n, row);
    if (!keys.length || Object.keys(row).every(key => key === 'line_no')) continue;
    const id = identity(row, keys, `${detail.key}[${n}]`);
    if (positions.has(id)) throw new FillProtectionError(`${detail.key}[${n}].${keys.join('+')} 页面定位标识重复`);
    positions.set(id, n);
  }
  const seen = new Set<string>();
  for (const { lineNo, values } of input) {
    const at = `${detail.key}[${lineNo}]`;
    const row = existing.get(lineNo);
    if (keys.length) {
      const id = identity(values, keys, at);
      if (seen.has(id)) throw new FillProtectionError(`${at}.${keys.join('+')} 输入定位标识重复`);
      seen.add(id);
      if (positions.has(id) && positions.get(id) !== lineNo) throw new FillProtectionError(`${at}.${keys.join('+')} 定位标识已移到其他行`);
      if (row) for (const key of keys) {
        if (row[key] !== values[key]) throw new FillProtectionError(`${at}.${key} 定位标识冲突或缺失`);
      }
    }
    if (row) for (const key of Object.keys(values)) {
      if (!Object.hasOwn(row, key) || row[key] === undefined) {
        throw new FillProtectionError(`页面明细${label}未返回待填字段 ${at}.${key}，停止填写`);
      }
    }
  }
  return existing;
}

function pageProtection(data: WorkbookCase, module: PageModule, before: PageValues, selection: FillSelection) {
  const sheets = detailSchemas(module.schema);
  const indexed = new Map<string, Map<number, PageDetailRow>>();
  function rows(detail: WorkbookDetailSchema) {
    if (!indexed.has(detail.key)) {
      const inputs = selection.only ? [] : workbookDetailRows(data, detail) ?? [];
      indexed.set(detail.key, indexRows(detail, pageDetailRows(before, detail),
        module.detailContextFields?.[detail.key] ?? [], inputs));
    }
    return indexed.get(detail.key)!;
  }
  for (const sheet of sheets) {
    if (!selection.only && workbookDetailRows(data, sheet)?.length &&
        (selection.onlyEmpty || module.detailContextFields?.[sheet.key])) rows(sheet);
  }
  const keys = module.contextFields ?? [];
  if (keys.length && identity(before, keys, 'data') !== identity(data.values, keys, 'data')) {
    throw new FillProtectionError(`data.${keys.join('+')} 当前对象与定位字段不符`);
  }

  // Expand declared dependencies at the selected line. A whole-sheet edge explicitly widens the scope.
  function protectedValue(root: string, lineNo?: number) {
    const seen = new Set<string>();
    function visit(path: string, line?: number): boolean {
      const position = JSON.stringify([path, line]);
      if (seen.has(position)) return false;
      seen.add(position);
      const whole = sheets.find(sheet => path === 'details.' + sheet.key);
      if (whole) {
        for (const [n, row] of rows(whole)) {
          if (Object.keys(row).every(key => key === 'line_no')) continue;
          if (Object.keys(row).some(key => key !== 'line_no' && hasValue(row[key]))) return true;
          if (Object.keys(whole.fields).some(key => visit(whole.key + '.' + key, n))) return true;
        }
      } else if (Object.hasOwn(module.schema.fields, path)) {
        if (!Object.hasOwn(before, path) || before[path] === undefined) throw new FillProtectionError(`data.${path} 未返回页面读值，停止填写`);
        if (hasValue(before[path])) return true;
      } else {
        const detail = sheets.find(sheet => path.startsWith(sheet.key + '.') &&
          Object.hasOwn(sheet.fields, path.slice(sheet.key.length + 1)));
        if (!detail || line === undefined) throw new FillProtectionError(`无法确认联动字段 ${path} 的范围，停止填写`);
        const row = rows(detail).get(line);
        const key = path.slice(detail.key.length + 1);
        if (row && (!Object.hasOwn(row, key) || row[key] === undefined)) throw new FillProtectionError(`${detail.key}[${line}].${key} 缺少联动读值`);
        if (row && hasValue(row[key])) return true;
      }
      return Boolean(module.fillEffects && Object.hasOwn(module.fillEffects, path) &&
        module.fillEffects[path]!.some(next => visit(next, line)));
    }
    return visit(root, lineNo);
  }
  return protectedValue;
}

export function selectFill(data: WorkbookCase, module: PageModule, selection: FillSelection, before?: PageValues) {
  const main = new Set<string>();
  const contexts = module.contextFields ?? [];
  const protect = before && pageProtection(data, module, before, selection);
  const selected = Object.entries(data.values).filter(([field]) => {
    if (contexts.includes(field)) return true;
    if (selection.only && !selection.only.includes(field) || selection.skip?.includes(field)) return false;
    if (selection.onlyEmpty && protect?.(field)) {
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
  } else if (selection.onlyEmpty && protect) {
    if (data.details) effective.details = { ...data.details };
    for (const detail of detailSchemas(module.schema)) {
      const input = workbookDetailRows(data, detail);
      if (!input?.length) continue;
      const keys = module.detailContextFields?.[detail.key] ?? [];
      const protectedRows = new Map<number, ReadonlySet<string>>();
      const rows = input.flatMap(item => {
        const fields = new Set<string>();
        const values = Object.fromEntries(Object.entries(item.values).filter(([key]) => {
          if (keys.includes(key) || !protect(detail.key + '.' + key, item.lineNo)) return true;
          fields.add(key);
          return false;
        }));
        if (fields.size) protectedRows.set(item.lineNo, fields);
        return Object.keys(values).some(key => !keys.includes(key)) ? [{ ...item, values }] : [];
      });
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

// Let an adapter check its locating values without treating them as edits.
export function* fieldInputs(data: WorkbookCase, module: PageModule): Generator<WorkbookCase> {
  const main = module.contextFields ?? [];
  const values = Object.fromEntries(Object.entries(data.values).filter(([key]) => main.includes(key)));
  const base = { ...data, values, items: undefined, details: undefined };
  for (const key of Object.keys(module.schema.fields)) {
    if (main.includes(key) || data.values[key] === undefined) continue;
    yield { ...base, values: { ...values, [key]: data.values[key] } };
  }
  for (const detail of detailSchemas(module.schema)) {
    const keys = module.detailContextFields?.[detail.key] ?? [];
    for (const item of workbookDetailRows(data, detail) ?? []) {
      const identity = Object.fromEntries(Object.entries(item.values).filter(([key]) => keys.includes(key)));
      for (const key of Object.keys(detail.fields)) {
        if (keys.includes(key) || item.values[key] === undefined) continue;
        const rows = [{ ...item, values: { ...identity, [key]: item.values[key] } }];
        yield detail.isLegacyItems ? { ...base, items: rows } : { ...base, details: { [detail.key]: rows } };
      }
    }
  }
}

export function shellWord(value: string) {
  return /^[a-zA-Z0-9_./:=,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}
