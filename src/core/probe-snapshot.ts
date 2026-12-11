import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, mkdir, open, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { ProbeControl, ProbeMetadata } from './probe.ts';

type ProbeSnapshot = ProbeMetadata & { schemaVersion: 1 };
type ControlState = Pick<ProbeControl, 'disabled' | 'required'>;
type SelectOption = { value: string; label: string };

export interface ProbeDiff {
  baseline: string;
  added: ProbeControl[];
  removed: ProbeControl[];
  changedState: { key: string; control: ProbeControl; before: ControlState; after: ControlState }[];
  changedOptions: { key: string; control: ProbeControl; addedOptions: SelectOption[]; removedOptions: SelectOption[] }[];
}

type Check = (value: unknown) => boolean;
type Keys = Readonly<Record<string, Check>>;

function shape(required: Keys, optional: Keys = {}): Check {
  return value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const fields = value as Record<string, unknown>;
    return Object.entries(required).every(([key, check]) => Object.hasOwn(fields, key) && check(fields[key])) &&
      Object.entries(fields).every(([key, field]) => Object.hasOwn(required, key) ||
        Object.hasOwn(optional, key) && (field === undefined || optional[key]!(field)));
  };
}

const arrayOf = (check: Check): Check => value => Array.isArray(value) && value.every(check);
const string: Check = value => typeof value === 'string';
const boolean: Check = value => typeof value === 'boolean';
const index: Check = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const framePath: Check = value => Array.isArray(value) && value.length > 0 && value.every(part => typeof part === 'string' && part.length > 0);
const origin: Check = value => {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
  } catch {
    return false;
  }
};

const element = { tag: string };
const attributes = { role: string, id: string, name: string, testId: string, framePath };
const option = shape({ value: string }, { label: string });
const controlShape = shape({ ...element, disabled: boolean, required: boolean }, {
  ...attributes, type: string, formIndex: index, label: string, placeholder: string, options: arrayOf(option),
});
const control: Check = value => {
  if (!controlShape(value)) return false;
  const item = value as ProbeControl;
  return item.options === undefined || item.tag === 'select';
};
const snapshotShape = shape({
  schemaVersion: value => value === 1,
  pathname: value => typeof value === 'string' && /^\/[a-z\d_…/-]*(?:#\/[a-z\d_…/-]*)?$/i.test(value),
  urlPattern: value => typeof value === 'string' && /^\/[a-z\d_*/-]*(?:#\/[a-z\d_*/-]*)?$/i.test(value),
  headings: arrayOf(shape(element, { ...attributes, level: string, label: string })),
  forms: arrayOf(shape({ ...element, formIndex: index }, { ...attributes, label: string })),
  controls: arrayOf(control),
  validationRegions: arrayOf(shape(element, { ...attributes, live: string })),
  frames: arrayOf(shape({ framePath, crossOrigin: boolean }, { origin, skipped: boolean })),
}, { title: string });

function assertSnapshot(value: unknown): asserts value is ProbeSnapshot {
  if (!snapshotShape(value)) throw new Error('探针快照需要 schemaVersion 1，且只允许已知的页面结构字段。');
}

export async function saveProbeSnapshot(path: string, metadata: ProbeMetadata): Promise<string> {
  const snapshot = { ...metadata, schemaVersion: 1 };
  assertSnapshot(snapshot);
  const file = resolve(path);
  const directory = dirname(file);
  await mkdir(directory, { recursive: true });
  const pending = join(directory, `.pageseed-probe-${randomUUID()}.json`);
  const output = await open(pending, 'wx', 0o600);
  try {
    try {
      await output.writeFile(`${JSON.stringify(snapshot, null, 2)}\n`);
      await output.chmod(0o600);
    } finally {
      await output.close();
    }
    // Publish only after writing the full snapshot, without replacing an existing file.
    await link(pending, file).catch(cause => {
      if ((cause as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('探针快照路径已存在，请选择新文件。');
      throw cause;
    });
  } finally {
    await rm(pending, { force: true });
  }
  return file;
}

export async function readProbeSnapshot(path: string): Promise<ProbeSnapshot> {
  let value: unknown;
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) throw new Error('非普通文件');
      value = JSON.parse(await file.readFile('utf8'));
    } finally {
      await file.close();
    }
  } catch {
    throw new Error('无法读取探针基线，请提供可读的 JSON 快照文件。');
  }
  assertSnapshot(value);
  return value;
}

const escaped = (part: string) => part.replace(/[\\:#]/g, '\\$&');

function controlKey(control: ProbeControl): string {
  const { framePath, testId, id, name, type, role, label, tag, placeholder } = control;
  const prefix = `${JSON.stringify(framePath ?? [])}::`;
  if (testId) return `${prefix}testid:${escaped(testId)}`;
  if (id) return `${prefix}id:${escaped(id)}`;
  if (name) {
    const radioLabel = role === 'radio' || type === 'radio' ? `:${escaped(label ?? '')}` : '';
    return `${prefix}name:${escaped(name)}:${escaped(type ?? role ?? '')}${radioLabel}`;
  }
  return `${prefix}fallback:${JSON.stringify([tag, role, label, placeholder])}`;
}

function keyCounts(controls: readonly ProbeControl[]) {
  const counts = new Map<string, number>();
  for (const control of controls) {
    const key = controlKey(control);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function indexControls(controls: readonly ProbeControl[], duplicate: (key: string) => boolean) {
  const occurrences = new Map<string, number>();
  return new Map(controls.map(control => {
    const key = controlKey(control);
    if (!duplicate(key)) return [key, control] as const;
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    return [`${key}#${occurrence}`, control] as const;
  }));
}

function optionsOf(control: ProbeControl): SelectOption[] {
  return (control.options ?? []).map(({ value, label }) => ({ value, label: label ?? '' }));
}

function extraOptions(options: SelectOption[], other: SelectOption[]): SelectOption[] {
  const key = ({ value, label }: SelectOption) => JSON.stringify([value, label]);
  const remaining = new Map<string, number>();
  for (const option of other) remaining.set(key(option), (remaining.get(key(option)) ?? 0) + 1);
  return options.filter(option => {
    const id = key(option);
    const count = remaining.get(id) ?? 0;
    if (!count) return true;
    remaining.set(id, count - 1);
    return false;
  });
}

export function diffProbeSnapshots(path: string, baseline: ProbeMetadata, live: ProbeMetadata): ProbeDiff {
  const oldCounts = keyCounts(baseline.controls);
  const newCounts = keyCounts(live.controls);
  // Use the same ordinal scheme when a key is ambiguous in either snapshot.
  const duplicate = (key: string) => Math.max(oldCounts.get(key) ?? 0, newCounts.get(key) ?? 0) > 1;
  const before = indexControls(baseline.controls, duplicate);
  const after = indexControls(live.controls, duplicate);
  const diff: ProbeDiff = { baseline: resolve(path), added: [], removed: [], changedState: [], changedOptions: [] };
  for (const [key, control] of after) {
    const previous = before.get(key);
    if (!previous) {
      diff.added.push(control);
      continue;
    }
    if (previous.disabled !== control.disabled || previous.required !== control.required) {
      diff.changedState.push({ key, control, before: { disabled: previous.disabled, required: previous.required },
        after: { disabled: control.disabled, required: control.required } });
    }
    const oldOptions = optionsOf(previous);
    const newOptions = optionsOf(control);
    const addedOptions = extraOptions(newOptions, oldOptions);
    const removedOptions = extraOptions(oldOptions, newOptions);
    if (addedOptions.length || removedOptions.length) diff.changedOptions.push({ key, control, addedOptions, removedOptions });
  }
  for (const [key, control] of before) if (!after.has(key)) diff.removed.push(control);
  return diff;
}
