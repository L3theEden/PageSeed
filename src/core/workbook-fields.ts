import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type FieldKind = 'text' | 'number' | 'boolean' | 'date' | 'instant' | 'enum' | 'multi' | 'file';
export type FieldValue = string | number | boolean | readonly string[] | null;

export interface FieldOption {
  code: string;
  label?: string;
  aliases?: readonly string[];
}

interface FieldMetadata {
  label?: string;
  description?: string;
  requiredForSeed?: boolean;
  clearable?: boolean;
  sensitive?: boolean;
}

export type FieldSpec = FieldMetadata & (
  | { kind: 'enum'; options: readonly FieldOption[] }
  | { kind: 'multi'; options?: readonly FieldOption[] }
  | { kind: Exclude<FieldKind, 'enum' | 'multi'>; options?: never }
);
export type FieldDefinition = Exclude<FieldKind, 'enum'> | FieldSpec;
export type Fields = Readonly<Record<string, FieldDefinition>>;

type KindOf<D extends FieldDefinition> = D extends { kind: infer K } ? K : D;
type ValueOf<K> = K extends 'number' ? number : K extends 'boolean' ? boolean : K extends 'multi' ? readonly string[] : string;
type EnumOf<D> = D extends { kind: 'enum'; options: readonly { code: infer C extends string }[] } ? C : ValueOf<KindOf<Extract<D, FieldDefinition>>>;
export type TypedValues<F extends Fields> = {
  -readonly [K in keyof F]?: EnumOf<F[K]> | (F[K] extends { clearable: false } ? never : null);
};

export type CellInput = string | number | boolean | Date | null | undefined;

export interface WorkbookOptions {
  runId?: string;
  timeZone?: string;
  now?: Date;
}

interface ResolvedOptions {
  runId: string;
  today: string;
}

export function resolveOptions({ runId = randomUUID(), timeZone = 'UTC', now = new Date() }: WorkbookOptions): ResolvedOptions {
  const parts = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).formatToParts(now);
  const date = new Map(parts.map(({ type, value }) => [type, value]));
  return { runId, today: `${date.get('year')?.padStart(4, '0')}-${date.get('month')}-${date.get('day')}` };
}

export function fieldSpec(definition: FieldDefinition): FieldSpec {
  return typeof definition === 'string' ? { kind: definition } : definition;
}

export function isBlank(value: unknown): value is undefined | null | '' {
  return value === undefined || value === null || value === '';
}

export function assertVisibleWorkbookText(value: string): void {
  const invisible = value.match(/[\u00A0\u200B\u200C\u200D\uFEFF]/gu);
  if (!invisible) return;
  const points = [...new Set(invisible)].map(character =>
    `U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`);
  throw new Error(`文本含不可见字符 ${points.join('、')}。请重新键入该单元格，或移除不可见字符后粘贴。`);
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
  if (Number.isFinite(parsed.getTime())) {
    const iso = parsed.toISOString();
    if (validDate(iso.slice(0, 10))) return iso;
  }
}

function expandPlaceholders(value: string, options: ResolvedOptions): string {
  return value.replace(/\{\{([^{}]+)\}\}/g, (_match, key: string) => {
    if (key === 'run.id') return options.runId;
    if (key === 'today') return options.today;
    const shift = /^today([+-]\d+)d$/.exec(key)?.[1];
    if (shift !== undefined && Math.abs(Number(shift)) <= 36_600) {
      const shifted = new Date(`${options.today}T00:00:00.000Z`);
      shifted.setUTCDate(shifted.getUTCDate() + Number(shift));
      const iso = shifted.toISOString().slice(0, 10);
      if (validDate(iso)) return iso;
    }
    throw new Error('占位符无效。请使用 {{run.id}}、{{today}} 或 {{today±Nd}}（偏移不超过 36600 天）。');
  });
}

function optionCode(input: string, options: readonly FieldOption[]): string {
  if (options.some(({ code }) => code === input)) return input;
  const matches = options.filter(({ aliases }) => aliases?.includes(input));
  if (matches.length > 1) throw new Error('枚举别名对应多个选项。请使用稳定代码，并修复模块的别名配置。');
  const choice = matches[0];
  if (!choice) throw new Error(`枚举值无效。请使用模板中的代码 ${options.map(({ code }) => code).join('、')} 或已配置别名。`);
  return choice.code;
}

function attachmentPath(input: string, workbookPath: string): string {
  const file = resolve(dirname(workbookPath), input);
  try {
    if (statSync(file).isFile()) return file;
  } catch {
    // Report the same actionable feedback for a missing or inaccessible file.
  }
  throw new Error('附件不存在或不可读取。请填写实际文件的路径，相对路径以工作簿目录为准。');
}

export function parseField(input: CellInput, definition: FieldDefinition, workbookPath: string,
  options: ResolvedOptions, fromCli = false): FieldValue | undefined {
  if (isBlank(input)) return undefined;
  const spec = fieldSpec(definition);
  if (input === '__CLEAR__') {
    if (spec.clearable === false) throw new Error('该字段不支持清空。请填入有效值或留空以保持页面原值。');
    return null;
  }
  const value = typeof input === 'string' ? expandPlaceholders(input, options) : input;
  if (typeof value === 'string') assertVisibleWorkbookText(value);
  switch (spec.kind) {
    case 'text':
      if (typeof value === 'string') return /^\\+__CLEAR__$/.test(value) ? value.slice(1) : value;
      throw new Error('应为 Excel 文本。请将列设为文本格式，再重新键入原值以保留前导零。');
    case 'number': {
      const parsed = fromCli && typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
        ? Number(value) : value;
      if (typeof parsed === 'number' && Number.isFinite(parsed)) return parsed;
      throw new Error('应为 Excel 数字。请去掉文本前缀并重新输入数值。');
    }
    case 'boolean':
      if (typeof value === 'boolean') return value;
      if (fromCli && typeof value === 'string' && /^(true|false)$/i.test(value)) return /^true$/i.test(value);
      throw new Error('应为 Excel 布尔值 TRUE/FALSE。请去掉引号后重新输入。');
    case 'date': {
      if (typeof value === 'string' && validDate(value)) return value;
      if (value instanceof Date && Number.isFinite(value.getTime())) {
        const iso = value.toISOString();
        const date = iso.slice(0, 10);
        // The Excel 1900 date system includes a fictitious 29 February 1900.
        if (iso.endsWith('T00:00:00.000Z') && validDate(date) && date >= '1900-03-01') return date;
      }
      throw new Error('应为 YYYY-MM-DD 文本或 1900-03-01 以后的 Excel 原生纯日期，请移除时间部分。');
    }
    case 'instant': {
      const instant = typeof value === 'string' ? normalizedInstant(value) : undefined;
      if (instant !== undefined) return instant;
      throw new Error('应为带秒和明确时区偏移（Z 或 ±HH:mm）的 ISO 文本，例如 2026-12-09T08:30:15+08:00。');
    }
    case 'enum':
      if (typeof value === 'string') return optionCode(value.trim(), spec.options);
      throw new Error('枚举应为文本。请从模板下拉中选择代码。');
    case 'multi': {
      if (typeof value !== 'string') throw new Error('多选应为文本，以半角或全角分号分隔选项。');
      const tokens = value.split(/[;；]/).map((token) => token.trim());
      if (tokens.some((token) => !token)) throw new Error('多选包含空项。请移除多余分号。');
      const choices = spec.options;
      const selections = choices ? tokens.map((token) => optionCode(token, choices)) : tokens;
      if (new Set(selections).size !== selections.length) throw new Error('多选包含重复项。请保留每项一次。');
      return selections;
    }
    case 'file':
      if (typeof value === 'string' && value.trim()) return attachmentPath(value, workbookPath);
      throw new Error('附件路径应为文本。请粘贴实际文件路径。');
  }
}
