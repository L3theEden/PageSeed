import type { Page } from '@playwright/test';
import { selectFill } from './fill-selection.ts';
import type { ProtectedFillFields } from './fill-selection.ts';
import { highlightFill } from './highlight.ts';
import type { FieldComparison } from './highlight.ts';
import { pageDetailRows } from './module.ts';
import type { PageModule, PageValues, Progress } from './module.ts';
import { masked } from './redact.ts';
import type { createRedactor } from './redact.ts';
import type { RunOptions } from './run.ts';
import { detailSchemas, fieldSpec, workbookDetailRows } from './workbook.ts';
import type { WorkbookCase, WorkbookSchema } from './workbook.ts';

function compareFields(fields: WorkbookSchema['fields'], input: WorkbookCase['values'],
  before: Record<string, unknown>, after: Record<string, unknown>, protectedFields?: ReadonlySet<string>,
  row?: { lineNo: number; detail?: string }): FieldComparison[] {
  return Object.entries(fields).map(([field, specification]) => {
    const value = Object.hasOwn(input, field) ? input[field] : undefined;
    const sensitive = fieldSpec(specification).sensitive;
    const changed = JSON.stringify(before[field]) !== JSON.stringify(after[field]);
    return {
      field, ...row,
      action: protectedFields?.has(field) ? '跳过(已有值)' : value === undefined ? '跳过' : value === null ? '清空' : '填写',
      before: sensitive ? masked : before[field],
      after: sensitive ? masked : after[field],
      linkedChange: value === undefined && changed,
      changed,
    };
  });
}

function observe(before: PageValues, after: PageValues, data: WorkbookCase, module: PageModule, protectedFields?: ProtectedFillFields) {
  const summary = compareFields(module.schema.fields, data.values, before, after, protectedFields?.main);
  for (const detail of detailSchemas(module.schema)) {
    const beforeRows = pageDetailRows(before, detail);
    const afterRows = pageDetailRows(after, detail);
    if (!beforeRows || !afterRows) continue;
    const inputs = new Map(workbookDetailRows(data, detail)?.map(item => [item.lineNo, item.values]));
    const prior = new Map(beforeRows.map(item => [item.line_no, item]));
    const current = new Map(afterRows.map(item => [item.line_no, item]));
    const protectedRows = detail.isLegacyItems ? protectedFields?.items : protectedFields?.details.get(detail.key);
    const lineNos = [...new Set([...inputs.keys(), ...prior.keys(), ...current.keys()])].sort((a, b) => a - b);
    for (const lineNo of lineNos) {
      const row = detail.isLegacyItems ? { lineNo } : { lineNo, detail: detail.key };
      summary.push(...compareFields(detail.fields, inputs.get(lineNo) ?? {}, prior.get(lineNo) ?? {},
        current.get(lineNo) ?? {}, protectedRows?.get(lineNo), row));
    }
  }
  return summary;
}

interface FillAttempt {
  page: Page;
  data: WorkbookCase;
  options: Pick<RunOptions, 'mode' | 'module' | 'selection' | 'noHighlight'>;
  assertOrigin(url: string): void;
  redactor: ReturnType<typeof createRedactor>;
  progress: Progress;
  track: Progress;
  onSelection(effective: WorkbookCase): void;
}

export async function fillCase({ page, data, options, assertOrigin, redactor, progress, track, onSelection }: FillAttempt) {
  const { mode, module, selection, noHighlight } = options;
  progress('page.fill');
  assertOrigin(page.url());
  const before = await module.readValues?.(page);
  assertOrigin(page.url());
  redactor.rememberPage(before);

  const planned = mode === 'fill' ? selectFill(data, module, selection ?? {}, before) : undefined;
  const effective = planned?.effective ?? data;
  onSelection(effective);
  assertOrigin(page.url());
  await module.fill(page, effective, track);
  assertOrigin(page.url());

  const after = await module.readValues?.(page);
  assertOrigin(page.url());
  redactor.rememberPage(after);
  const comparison = before && after ? observe(before, after, effective, module, planned?.protectedFields) : undefined;
  if (comparison) progress('page.comparison', comparison);
  if (mode === 'seed') return;

  if (module.readValidationErrors) {
    const warnings = await module.readValidationErrors(page).catch(() => undefined);
    assertOrigin(page.url());
    if (!warnings) progress('页面告警', '无法读取页面校验提示，请在表单上核对。');
    for (const warning of warnings ?? []) progress('页面告警', redactor.sensitive ? masked : warning);
  }
  assertOrigin(page.url());
  if (comparison && !noHighlight) await highlightFill(page, module, comparison).catch(() => undefined);
  assertOrigin(page.url());
}

export async function nextFillCase(
  input: { ask(message: string): Promise<string | undefined> },
  loadCase: (caseId: string) => Promise<WorkbookCase>,
  reportError: (error: unknown) => void,
) {
  let next = await input.ask('可在同一窗口继续操作。输入下一条 case_id 可重开同模块表单填写，按 Enter 或关闭页面结束。');
  while (next) {
    try {
      return await loadCase(next);
    } catch (error) {
      reportError(error);
      next = await input.ask('可输入另一个 case_id，按 Enter 或关闭页面结束。');
    }
  }
}
