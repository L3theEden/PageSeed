import { fieldSpec } from './workbook.ts';
import type { FieldDefinition, WorkbookCase, WorkbookSchema } from './workbook.ts';

export const masked = '[已脱敏]';

export function createRedactor(schema: WorkbookSchema) {
  const fields = new Set<string>();
  for (const group of [schema.fields, schema.items?.fields]) {
    for (const [key, spec] of Object.entries(group ?? {}) as [string, FieldDefinition][]) {
      if (fieldSpec(spec).sensitive) fields.add(key);
    }
  }
  const tokens = new Set<string>();
  const scalars = new Set<number | boolean>();
  function remember(key: string, value: unknown) {
    if (!fields.has(key)) return;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === 'string' && item !== '') tokens.add(item);
      if (typeof item === 'number' || typeof item === 'boolean') scalars.add(item);
      if (typeof item === 'number') tokens.add(String(item));
    }
  }
  function collect(data: WorkbookCase) {
    for (const [key, value] of Object.entries(data.values)) remember(key, value);
    for (const item of data.items ?? []) {
      for (const [key, value] of Object.entries(item.values)) remember(key, value);
    }
  }
  function redact<T>(value: T): T {
    function sanitize(raw: unknown): unknown {
      if (typeof raw === 'string') {
        return [...tokens].sort((a, b) => b.length - a.length).reduce((result, token) => result.replaceAll(token, masked), raw);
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
  return { sensitive: fields.size > 0, collect, remember, redact };
}
