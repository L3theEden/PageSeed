import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import type { AttachOptions } from './attach.ts';
import { formatTable } from './console-table.ts';
import { assertAuthenticated } from './environment.ts';
import { fillCase, nextFillCase } from './fill-loop.ts';
import { checkSelection, selectFill, shellWord } from './fill-selection.ts';
import type { FillSelection } from './fill-selection.ts';
import type { FieldComparison } from './highlight.ts';
import { runsRoot } from './ledger.ts';
import type { Environment, FieldProgress, PageModule, Progress, SeedOutcome } from './module.ts';
import { createOriginGuard } from './origin-guard.ts';
import { printRecovery, recoveryProgress } from './recovery.ts';
import { createRedactor } from './redact.ts';
import { createRunSession } from './session-lifecycle.ts';
import { applyOverrides, assertSeedInput, fieldSpec, loadWorkbook, selectCase } from './workbook.ts';
import type { WorkbookCase } from './workbook.ts';

export interface RunOptions {
  mode: 'validate' | 'fill' | 'seed';
  system: string;
  environmentName: string;
  environment: Environment;
  module: PageModule;
  dataFile: string;
  caseId: string;
  overrides?: readonly string[];
  params?: Readonly<Record<string, string>>;
  attach?: AttachOptions;
  dryRun?: boolean;
  trace?: boolean;
  record?: boolean;
  configFile?: string;
  selection?: FillSelection;
  noHighlight?: boolean;
  json?: boolean;
  onPrepared?: (caseId: string, attachedUrl?: string) => Promise<void>;
  onReport?: (report: RunReport) => void;
}

export interface RunResult {
  exitCode: number;
  outcome?: SeedOutcome;
}

export interface RunReport {
  runId: string; mode: string; system: string; environment: string; module: string; status: string;
  codeVersion: string; templateVersion: number; workbook: string; requestedCase: string; caseName?: string;
  redaction: { applied: boolean; sensitive: boolean };
  data?: WorkbookCase; effectiveData?: WorkbookCase; outcome?: SeedOutcome; error?: string; evidence: string[];
  steps: { step: string; at: string; detail?: unknown; field?: FieldProgress }[];
}

function newRunId() {
  return `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID()}`;
}

function codeVersion() {
  try {
    const git = (args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const revision = git(['rev-parse', '--short=12', 'HEAD']);
    return git(['status', '--porcelain', '--untracked-files=normal']) ? `${revision}-dirty` : revision;
  } catch {
    return 'source-export';
  }
}

export function dataError(error: unknown, module: Pick<PageModule, 'schema'>) {
  const issues = (error as { issues?: { source: { field?: string; file: string; sheet: string; row: number; cell?: string }; message: string }[] })?.issues;
  if (issues) {
    const details = issues.map(({ source, message }) => {
      const definitions = source.sheet === 'items' ? module.schema.items?.fields : module.schema.fields;
      const key = source.field;
      if (key && definitions && Object.hasOwn(definitions, key) && fieldSpec(definitions[key]!).sensitive) {
        return [source.file, source.sheet, `第 ${source.row} 行`, key, source.cell, '敏感字段格式有误，请按工作簿说明核查'].filter(Boolean).join(' / ');
      }
      return message;
    });
    return [`工作簿发现 ${issues.length} 项问题，请修正后再运行`, ...details].join('\n');
  }
  return error instanceof Error ? error.message : String(error);
}

function makeJournal(options: RunOptions, runId: string, log: (...args: unknown[]) => void) {
  const dir = join(runsRoot, runId);
  const journal = join(dir, 'run.json');
  const redactor = createRedactor(options.module.schema);
  const write = (options.mode !== 'validate' && !options.dryRun) || options.record;
  if (write) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const record: RunReport = {
    runId, mode: options.mode, system: options.system, environment: options.environmentName, module: options.module.schema.moduleId,
    status: 'started', codeVersion: codeVersion(), templateVersion: options.module.schema.version, workbook: options.dataFile,
    requestedCase: options.caseId, redaction: { applied: true, sensitive: redactor.sensitive }, steps: [], evidence: [],
  };
  function save() {
    if (!write) return;
    writeFileSync(`${journal}.tmp`, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
    renameSync(`${journal}.tmp`, journal);
  }
  const progress: Progress = (step, detail, field) => {
    const safe = redactor.redact(detail);
    record.steps.push({ step, at: new Date().toISOString(), detail: safe, field });
    save();
    if (step === 'page.comparison') {
      if (!options.json) {
        log(formatTable(['字段', '动作', '填前', '填后', '联动'], (safe as FieldComparison[]).map(entry => [
          entry.lineNo === undefined ? entry.field : `${entry.lineNo}.${entry.field}`,
          entry.action, entry.before, entry.after, entry.linkedChange ? '是' : '',
        ])));
      }
    } else if (field?.stage !== 'verified') log(`[${step}]`, safe ?? '');
  };
  let reported = false;
  function announce() {
    if (reported) return;
    reported = true;
    options.onReport?.(record);
    if (write) log(`运行记录 ${journal}`);
  }
  return { dir, record, save, announce, progress, redactor };
}

export async function run(options: RunOptions): Promise<RunResult> {
  const { mode, environment, module, dataFile, attach } = options;
  const selection = options.selection ?? {};
  const log = options.json ? console.error : console.log;
  const firstRunId = newRunId();
  let current = makeJournal(options, firstRunId, log);
  const session = createRunSession(options, log);
  const guard = createOriginGuard(attach ? environment : undefined, () => { void session.disconnect(); });
  let page: Page | undefined;
  let tracing: BrowserContext | undefined;
  let onPage = false;
  let effective: WorkbookCase | undefined;
  let unwatch: (() => void) | undefined;
  let recovery = recoveryProgress();
  function loadCase(caseId: string, runId: string) {
    const settings = { runId, timeZone: environment.timeZone };
    return loadWorkbook(dataFile, module.schema, settings).then(rows =>
      applyOverrides(selectCase(rows, caseId), module.schema, options.overrides ?? [], settings));
  }
  function readOnlyStatus(status: string) {
    current.record.status = status;
    return { exitCode: 0 };
  }
  function remember(data: WorkbookCase) {
    current.redactor.collect(data);
    current.record.data = current.redactor.redact(data);
    current.record.caseName = current.redactor.redact(data.caseName);
  }
  const track: Progress = (step, detail, field) => {
    recovery.track(field);
    current.progress(step, detail, field);
  };
  try {
    current.progress('validate.workbook');
    if (mode === 'fill') checkSelection(module, selection);
    let data = await loadCase(options.caseId, firstRunId);
    remember(data);
    if (mode === 'validate' || options.dryRun) {
      if (mode === 'seed') {
        if (!module.seed) throw new Error('该模块未注册独立 Seed 路径');
        assertSeedInput(data, module.schema);
      }
      if (mode === 'fill') {
        current.record.effectiveData = current.redactor.redact(selectFill(data, module, selection).effective);
        if (selection.onlyEmpty) log('--only-empty 会在读取实际页面后判定，预览只显示候选字段。');
      }
      if (!options.json) log(JSON.stringify(current.record.effectiveData ?? current.redactor.redact(data), null, 2));
      return readOnlyStatus(options.dryRun ? 'planned' : 'valid');
    }
    if (mode === 'seed') {
      if (!module.seed) throw new Error('该模块未注册独立 Seed 路径');
      assertSeedInput(data, module.schema);
    }
    if (!attach && environment.manualLogin && !process.stdin.isTTY) throw new Error('人工登录需要交互终端');
    if (attach) guard.assert(attach.url);
    await options.onPrepared?.(data.caseId);
    if (mode === 'fill') log(`填写前提示 ${module.autoSaveNotice}`);
    const { page: active, context } = await session.start(current.progress);
    page = active;
    if (session.interrupted) {
      current.record.status = 'interrupted';
      return { exitCode: 130 };
    }
    unwatch = guard.watch(active, detail => current.progress('page.dialog', detail), () => current.redactor.sensitive);
    while (true) {
      recovery = recoveryProgress();
      effective = undefined;
      current.progress(attach ? 'page.assertAttached' : 'page.open');
      if (!attach) await module.open(active, environment, options.params);
      else guard.assert(active.url());
      await assertAuthenticated(active, environment);
      await module.assertReady(active);
      guard.assert(active.url());
      if (attach) await options.onPrepared?.(data.caseId, active.url());
      onPage = true;
      if (!current.redactor.sensitive && (!attach || options.trace)) {
        if (attach) log('附着 trace 可能录入同一上下文其他标签页，请先审查再分享。');
        await context.tracing.start({ screenshots: true, snapshots: true });
        tracing = context;
      }
      await fillCase({
        page: active, data, options,
        assertOrigin: guard.assert,
        redactor: current.redactor,
        progress: current.progress,
        track,
        onSelection(input) {
          effective = input;
          if (mode === 'fill' && options.selection) current.record.effectiveData = current.redactor.redact(input);
        },
      });
      if (mode === 'seed') {
        current.progress('seed.start');
        const outcome = await module.seed!(active, data, current.progress);
        current.record.outcome = current.redactor.redact(outcome);
        current.record.status = outcome.status;
        if (outcome.status === 'created') log(`已读回创建记录 ${current.redactor.redact(outcome.businessId)}`);
        else console.error(current.redactor.redact(outcome.reason));
        if (outcome.status === 'unknown') console.error(`提交结果待确认，请先查询 ${current.redactor.redact(outcome.lookup)}`);
        return { exitCode: outcome.status === 'created' ? 0 : outcome.status === 'unknown' ? 2 : 1, outcome };
      }
      current.record.status = 'filled';
      current.progress('fill.handoff');
      if (attach) return { exitCode: 0 };
      if (tracing) {
        await tracing.tracing.stop();
        tracing = undefined;
      }
      current.announce();
      let nextId: string | undefined;
      const next = await nextFillCase(session.input(active), caseId => loadCase(caseId, nextId ??= newRunId()),
        error => console.error(dataError(error, module)));
      if (!next || !nextId) return { exitCode: session.interrupted ? 130 : 0 };
      data = next;
      current = makeJournal({ ...options, caseId: data.caseId }, nextId, log);
      remember(data);
      await options.onPrepared?.(data.caseId);
      onPage = false;
    }
  } catch (error) {
    current.record.status = session.interrupted ? 'interrupted' : 'failed';
    const detail = guard.failure?.message ?? (onPage && current.redactor.sensitive ?
      '敏感运行中止，请在浏览器核查该步骤。' : dataError(error, module));
    current.record.error = current.redactor.redact(detail);
    console.error(`${current.record.steps.at(-1)?.step ?? 'run'} ${current.record.error}`);
    if (mode === 'fill' && effective && !session.interrupted && !guard.failure) {
      const details = recovery.describe(options, current.record.requestedCase, effective);
      current.progress('fill.recovery', details);
      if (details.command && !options.json) printRecovery(details.command, options, log, current.redactor.redact);
    }
    return { exitCode: session.interrupted ? 130 : 1 };
  } finally {
    try {
      const failure = ['failed', 'rejected', 'unknown'].includes(current.record.status);
      if (failure && onPage && !guard.failure && !current.redactor.sensitive && page && !page.isClosed()) {
        try {
          guard.assert(page.url());
          const image = await page.screenshot({ timeout: 2500 });
          guard.assert(page.url());
          const screenshot = join(current.dir, 'failure.png');
          writeFileSync(screenshot, image);
          current.record.evidence.push(screenshot);
        } catch {
          // The page can close or navigate while recovery evidence is captured.
        }
      }
      if (tracing) {
        const path = failure && !guard.failure ? join(current.dir, 'trace.zip') : undefined;
        await tracing.tracing.stop({ path }).then(() => { if (path) current.record.evidence.push(path); }, () => undefined);
      }
      for (const path of current.record.evidence) {
        log(`${path.endsWith('.png') ? 'open' : 'npx playwright show-trace'} ${shellWord(path)}`);
      }
      current.save();
      current.announce();
    } finally {
      unwatch?.();
      await session.stop();
    }
  }
}
