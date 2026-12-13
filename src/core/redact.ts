import { pageDetailRows } from './module.ts';
import type { PageValues } from './module.ts';
import { urlPrivateDetails } from './route.ts';
import { detailSchemas, workbookDetailRows } from './workbook.ts';
import type { WorkbookCase, WorkbookSchema } from './workbook.ts';
import { fieldSpec, type Fields } from './workbook-fields.ts';

export const masked = '[已脱敏]';

export function redactionMemory() {
  return { tokens: new Set<string>(), scalars: new Set<number | boolean>() };
}

export function createRedactor(schema: WorkbookSchema, { tokens, scalars } = redactionMemory()) {
  const details = detailSchemas(schema);
  const groups = new Map([['data', sensitiveFields(schema.fields)], ...details.map(detail =>
    [detail.sheet, sensitiveFields(detail.fields)] as const)]);
  const fields = new Set([...groups.values()].flatMap(group => [...group]));

  function sensitiveFields(definitions: Fields) {
    return new Set(Object.entries(definitions).filter(([, spec]) => fieldSpec(spec).sensitive).map(([key]) => key));
  }
  function remember(key: string, value: unknown, sheet = 'data') {
    if (!groups.get(sheet)?.has(key)) return;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === 'string' && item !== '') {
        tokens.add(item);
        const encoded = encodeURIComponent(item.toWellFormed());
        tokens.add(encoded);
        tokens.add(new URLSearchParams([['', item]]).toString().slice(1));
      } else if (typeof item === 'number' || typeof item === 'boolean') {
        scalars.add(item);
        tokens.add(String(item));
      }
    }
  }
  function rememberFields(values: Record<string, unknown>, sheet: string) {
    for (const key of groups.get(sheet) ?? []) {
      if (Object.hasOwn(values, key)) remember(key, values[key], sheet);
    }
  }
  function collect(data: WorkbookCase) {
    rememberFields(data.values, 'data');
    for (const detail of details) {
      for (const item of workbookDetailRows(data, detail) ?? []) rememberFields(item.values, detail.sheet);
    }
  }
  function rememberUrl(url: URL, patterns?: readonly string[]) {
    for (const detail of urlPrivateDetails(url, true, patterns)) tokens.add(detail);
  }
  function rememberPage(values: PageValues | undefined) {
    if (!values) return;
    rememberFields(values, 'data');
    for (const detail of details) {
      for (const item of pageDetailRows(values, detail) ?? []) rememberFields(item, detail.sheet);
    }
  }
  function redact<T>(value: T): T {
    const textTokens = [...tokens].sort((a, b) => b.length - a.length);
    function sanitize(raw: unknown): unknown {
      if (typeof raw === 'string') {
        return textTokens.reduce((result, token) => result.replaceAll(token, masked), raw);
      }
      if (Array.isArray(raw)) return raw.map(sanitize);
      if ((typeof raw === 'number' || typeof raw === 'boolean') && scalars.has(raw)) return masked;
      if (raw && typeof raw === 'object') {
        return Object.fromEntries(Object.entries(raw).map(([key, item]) => [key, fields.has(key) ? masked : sanitize(item)]));
      }
      return raw;
    }
    return sanitize(value) as T;
  }

  function redactCase(data: WorkbookCase): WorkbookCase {
    function safeValues(values: WorkbookCase['values'], sheet: string) {
      return Object.fromEntries(Object.entries(values).map(([key, value]) =>
        [key, groups.get(sheet)?.has(key) ? masked : redact(value)]));
    }
    function safeRows(sheet: string, rows: NonNullable<WorkbookCase['items']>) {
      return rows.map(row => ({ ...row, source: { ...row.source, file: redact(row.source.file) }, values: safeValues(row.values, sheet) }));
    }
    return { ...data, caseId: redact(data.caseId), caseName: redact(data.caseName),
      source: { ...data.source, file: redact(data.source.file) }, values: safeValues(data.values, 'data'),
      items: data.items && safeRows('items', data.items),
      details: data.details && Object.fromEntries(Object.entries(data.details).map(([sheet, rows]) => [sheet, safeRows(sheet, rows)])),
    };
  }

  return { sensitive: fields.size > 0, collect, remember, rememberPage, rememberUrl, redact, redactCase };
}
