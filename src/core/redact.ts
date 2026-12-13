import { isAbsolute } from 'node:path';
import { pageDetailRows } from './module.ts';
import type { PageModule, PageValues } from './module.ts';
import { urlPrivateDetails } from './route.ts';
import { detailSchemas, workbookDetailRows } from './workbook.ts';
import type { WorkbookCase, WorkbookSchema } from './workbook.ts';
import { fieldSpec, type Fields } from './workbook-fields.ts';

export const masked = '[已脱敏]';

/** Separate the portable evidence surface from local navigation and reconciliation handles. */
export function portableText(text: string) {
  if (isAbsolute(text)) return masked;
  return text.replace(/(?:https?|wss?):\/\/[^\s"'<>]+/gi, masked)
    .replace(/(?:\/(?:Users|home|private|tmp|var)\/|[A-Za-z]:\\)[^\r\n"']+/g, masked);
}

export function portableEvidence<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value, (_, item) => typeof item === 'string' ? portableText(item) : item) ?? 'null') as T;
}

export function redactionMemory() {
  return { tokens: new Set<string>(), scalars: new Set<number | boolean>() };
}

export function createRedactor(schema: WorkbookSchema, { tokens, scalars } = redactionMemory(),
  module?: Pick<PageModule, 'contextFields' | 'detailContextFields'>) {
  const details = detailSchemas(schema);
  const groups = new Map([['data', sensitiveFields(schema.fields)], ...details.map(detail =>
    [detail.sheet, sensitiveFields(detail.fields)] as const)]);
  for (const key of module?.contextFields ?? []) groups.get('data')!.add(key);
  for (const detail of details) {
    for (const key of module?.detailContextFields?.[detail.key] ?? []) groups.get(detail.sheet)!.add(key);
  }
  const fields = new Set([...groups.values()].flatMap(group => [...group]));

  function sensitiveFields(definitions: Fields) {
    return new Set(Object.entries(definitions).filter(([, spec]) => fieldSpec(spec).sensitive || fieldSpec(spec).kind === 'file').map(([key]) => key));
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
        [key, groups.get(sheet)?.has(key) ? masked : portableEvidence(redact(value))]));
    }
    function safeRows(sheet: string, rows: NonNullable<WorkbookCase['items']>) {
      return rows.map(row => ({ ...row, source: { ...row.source, file: portableText(redact(row.source.file)) }, values: safeValues(row.values, sheet) }));
    }
    return { ...data, caseId: redact(data.caseId), caseName: redact(data.caseName),
      source: { ...data.source, file: portableText(redact(data.source.file)) }, values: safeValues(data.values, 'data'),
      items: data.items && safeRows('items', data.items),
      details: data.details && Object.fromEntries(Object.entries(data.details).map(([sheet, rows]) => [sheet, safeRows(sheet, rows)])),
    };
  }

  return { sensitive: fields.size > 0, collect, remember, rememberPage, rememberUrl, redact, redactCase };
}
