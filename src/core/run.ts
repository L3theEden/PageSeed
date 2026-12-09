import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';
import type { BrowserContext, Dialog, Frame, Page } from '@playwright/test';
import { connectAttachedPage } from './attach.ts';
import type { AttachOptions } from './attach.ts';
import { formatTable } from './console-table.ts';
import { assertAuthenticated, contextOptions, launchOptions } from './environment.ts';
import { checkSelection, selectFill, shellWord } from './fill-selection.ts';
import type { FillSelection } from './fill-selection.ts';
import { highlightFill } from './highlight.ts';
import type { FieldComparison } from './highlight.ts';
import { runsRoot } from './ledger.ts';
import type { Environment, FieldProgress, PageModule, PageValues, Progress, SeedOutcome } from './module.ts';
import { createRedactor, masked } from './redact.ts';
import { assertAllowedOrigin } from './route.ts';
import { applyOverrides, assertSeedInput, fieldSpec, loadWorkbook, selectCase } from './workbook.ts';
import type { WorkbookCase, WorkbookSchema } from './workbook.ts';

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

function compareFields(fields: WorkbookSchema['fields'], input: WorkbookCase['values'],
  before: Record<string, unknown>, after: Record<string, unknown>, lineNo?: number,
  protectedFields?: ReadonlySet<string>): FieldComparison[] {
  return Object.entries(fields).map(([field, specification]) => {
    const value = Object.hasOwn(input, field) ? input[field] : undefined;
    const sensitive = fieldSpec(specification).sensitive;
    const changed = JSON.stringify(before[field]) !== JSON.stringify(after[field]);
    return {
      field, lineNo,
      action: protectedFields?.has(field) ? '跳过(已有值)' : value === undefined ? '跳过' : value === null ? '清空' : '填写',
      before: sensitive ? masked : before[field],
      after: sensitive ? masked : after[field],
      linkedChange: value === undefined && changed,
      changed,
    };
  });
}

function observe(before: PageValues, after: PageValues, data: WorkbookCase, module: PageModule, protectedFields: ReadonlySet<string>) {
  const summary = compareFields(module.schema.fields, data.values, before, after, undefined, protectedFields);
  const items = module.schema.items;
  if (!items || !before.items || !after.items) return summary;
  const inputs = new Map(data.items?.map(item => [item.lineNo, item.values]));
  const prior = new Map(before.items.map(item => [item.line_no, item]));
  const current = new Map(after.items.map(item => [item.line_no, item]));
  const lineNos = [...new Set([...inputs.keys(), ...prior.keys(), ...current.keys()])].sort((a, b) => a - b);
  return summary.concat(lineNos.flatMap(lineNo =>
    compareFields(items.fields, inputs.get(lineNo) ?? {}, prior.get(lineNo) ?? {}, current.get(lineNo) ?? {}, lineNo)));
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

function operator(page: Page, log: (...args: unknown[]) => void) {
  const input = createInterface({ input: process.stdin, output: process.stderr });
  const lines = input[Symbol.asyncIterator]();
  let close!: () => void;
  const closed = new Promise<undefined>(resolve => { close = () => resolve(undefined); });
  const stop = () => { close(); input.close(); };
  page.once('close', stop);
  input.on('SIGINT', () => process.emit('SIGINT'));
  return {
    async ask(message: string): Promise<string | undefined> {
      log(message);
      const line = await Promise.race([lines.next(), closed]);
      if (!line || line.done) return closed;
      return line.value.trim();
    },
    stop,
  };
}

function recoveryCommand(options: RunOptions, caseId: string, fields: readonly string[]) {
  const args = ['pageseed', 'fill', '--system', options.system, '--env', options.environmentName,
    '--module', options.module.schema.moduleId, '--data', options.dataFile, '--case', caseId, '--only', fields.join(',')];
  if (options.configFile) args.push('--config', options.configFile);
  if (options.selection?.onlyEmpty) args.push('--only-empty');
  if (options.attach) {
    const url = new URL(options.attach.url);
    if (url.search || url.hash) args.push('--url-clip');
    else args.push('--url', url.href);
    const cdp = new URL(options.attach.cdpUrl);
    if (cdp.protocol === 'ws:' || cdp.protocol === 'wss:') {
      cdp.protocol = cdp.protocol === 'ws:' ? 'http:' : 'https:';
      cdp.pathname = '/';
    }
    args.push('--cdp', cdp.origin);
    if (options.attach.incognito) args.push('--incognito');
    if (options.attach.title && !/[\p{C}]/u.test(options.attach.title)) args.push('--title', options.attach.title);
  }
  return args.map(shellWord).join(' ');
}

export async function run(options: RunOptions): Promise<RunResult> {
  const { mode, environment, module, dataFile, attach } = options;
  const selection = options.selection ?? {};
  const log = options.json ? console.error : console.log;
  const firstRunId = newRunId();
  let current = makeJournal(options, firstRunId, log);
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  let terminal: ReturnType<typeof operator> | undefined;
  let tracing: BrowserContext | undefined;
  let interrupted = false;
  const cancellation = new AbortController();
  let onPage = false;
  let originFailure: Error | undefined;
  let effective: WorkbookCase | undefined;
  let activeField: FieldProgress | undefined;
  let dialogListener: ((dialog: Dialog) => void) | undefined;
  let navigationListener: ((frame: Frame) => void) | undefined;
  const completed = new Set<string>();
  function assertAttachedOrigin(url: string) {
    if (originFailure) throw originFailure;
    if (!attach) return;
    try {
      assertAllowedOrigin(url, environment);
    } catch (error) {
      originFailure = error as Error;
      onPage = false;
      throw error;
    }
  }
  const signal = () => {
    interrupted = true;
    cancellation.abort(new Error('已中断'));
    terminal?.stop();
    void cleanup?.().catch(() => undefined);
  };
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
    if (field?.stage === 'started') activeField = field;
    if (field?.stage === 'verified') {
      if (field.lineNo === undefined) completed.add(field.field);
      activeField = undefined;
    }
    current.progress(step, detail, field);
  };
  process.once('SIGINT', signal);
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
    if (attach) assertAttachedOrigin(attach.url);
    await options.onPrepared?.(data.caseId);
    if (mode === 'fill') log(`填写前提示 ${module.autoSaveNotice}`);
    if (attach) {
      current.progress('browser.attach');
      const attached = await connectAttachedPage({ ...attach, environment, signal: cancellation.signal });
      page = attached.page;
      context = page.context();
      cleanup = attached.disconnect;
    } else {
      current.progress('browser.launch');
      const browser = await chromium.launch(launchOptions(environment, mode !== 'fill' && !environment.manualLogin));
      cleanup = () => browser.close();
      context = await browser.newContext(contextOptions(environment));
      context.setDefaultTimeout(environment.timeoutMs ?? 8000);
      context.setDefaultNavigationTimeout(environment.navigationTimeoutMs ?? 15000);
      page = await context.newPage();
      if (environment.manualLogin) {
        current.progress('browser.login');
        terminal = operator(page, log);
        await page.goto(new URL(environment.loginUrl ?? environment.baseUrl, environment.baseUrl).href);
        if (await terminal.ask('请在浏览器完成登录后，在终端按 Enter。') === undefined) throw new Error('登录期间浏览器已关闭或操作已取消');
      }
    }
    if (interrupted) {
      current.record.status = 'interrupted';
      return { exitCode: 130 };
    }
    const active = page;
    dialogListener = dialog => {
      try {
        assertAttachedOrigin(active.url());
      } catch {
        void cleanup?.().catch(() => undefined);
        return;
      }
      const type = dialog.type();
      const detail = { type, message: current.redactor.sensitive ? masked : dialog.message(),
        response: type === 'alert' ? 'acknowledged' : 'dismissed' };
      const operation = type === 'alert' ? dialog.accept() : dialog.dismiss();
      void operation.catch(() => undefined);
      current.progress('page.dialog', detail);
    };
    active.on('dialog', dialogListener);
    if (attach) {
      navigationListener = frame => {
        if (frame !== active.mainFrame()) return;
        try {
          assertAttachedOrigin(frame.url());
        } catch {
          void cleanup?.().catch(() => undefined);
        }
      };
      active.on('framenavigated', navigationListener);
    }
    while (true) {
      completed.clear();
      activeField = undefined;
      effective = undefined;
      current.progress(attach ? 'page.assertAttached' : 'page.open');
      if (!attach) await module.open(active, environment, options.params);
      else assertAttachedOrigin(active.url());
      await assertAuthenticated(active, environment);
      await module.assertReady(active);
      assertAttachedOrigin(active.url());
      if (attach) await options.onPrepared?.(data.caseId, active.url());
      onPage = true;
      if (!current.redactor.sensitive && (!attach || options.trace)) {
        if (attach) log('附着 trace 可能录入同一上下文其他标签页，请先审查再分享。');
        await context.tracing.start({ screenshots: true, snapshots: true });
        tracing = context;
      }
      current.progress('page.fill');
      const before = await module.readValues?.(active);
      assertAttachedOrigin(active.url());
      for (const [key, value] of Object.entries(before ?? {})) current.redactor.remember(key, value);
      for (const item of before?.items ?? []) {
        for (const [key, value] of Object.entries(item)) current.redactor.remember(key, value);
      }
      const planned = mode === 'fill' ? selectFill(data, module, selection, before) : { effective: data, protectedFields: new Set<string>() };
      effective = planned.effective;
      if (mode === 'fill' && options.selection) current.record.effectiveData = current.redactor.redact(effective);
      assertAttachedOrigin(active.url());
      await module.fill(active, effective, track);
      assertAttachedOrigin(active.url());
      const after = await module.readValues?.(active);
      assertAttachedOrigin(active.url());
      const comparison = before && after ? observe(before, after, effective, module, planned.protectedFields) : undefined;
      if (comparison) current.progress('page.comparison', comparison);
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
      if (module.readValidationErrors) {
        const warnings = await module.readValidationErrors(active).catch(() => undefined);
        assertAttachedOrigin(active.url());
        if (!warnings) current.progress('页面告警', '无法读取页面校验提示，请在表单上核对。');
        for (const warning of warnings ?? []) current.progress('页面告警', current.redactor.sensitive ? masked : warning);
      }
      assertAttachedOrigin(active.url());
      if (comparison && !options.noHighlight) await highlightFill(active, module, comparison).catch(() => undefined);
      assertAttachedOrigin(active.url());
      current.record.status = 'filled';
      current.progress('fill.handoff');
      if (attach) return { exitCode: 0 };
      if (tracing) {
        await tracing.tracing.stop();
        tracing = undefined;
      }
      current.announce();
      terminal ??= operator(active, log);
      const next = await terminal.ask('可在同一窗口继续操作。输入下一条 case_id 可重开同模块表单填写，按 Enter 或关闭页面结束。');
      if (!next) return { exitCode: interrupted ? 130 : 0 };
      const nextId = newRunId();
      try {
        data = await loadCase(next, nextId);
      } catch (error) {
        console.error(dataError(error, module));
        let retry: string | undefined;
        do {
          retry = await terminal.ask('可输入另一个 case_id，按 Enter 或关闭页面结束。');
          if (!retry) return { exitCode: interrupted ? 130 : 0 };
          try {
            data = await loadCase(retry, nextId);
            break;
          } catch (retryError) {
            console.error(dataError(retryError, module));
          }
        } while (true);
      }
      current = makeJournal({ ...options, caseId: data.caseId }, nextId, log);
      remember(data);
      await options.onPrepared?.(data.caseId);
      onPage = false;
    }
  } catch (error) {
    current.record.status = interrupted ? 'interrupted' : 'failed';
    const detail = originFailure?.message ?? (onPage && current.redactor.sensitive ? '敏感运行中止，请在浏览器核查该步骤。' : dataError(error, module));
    current.record.error = current.redactor.redact(detail);
    console.error(`${current.record.steps.at(-1)?.step ?? 'run'} ${current.record.error}`);
    if (mode === 'fill' && effective && !interrupted && !originFailure) {
      const failed = activeField;
      const remaining = Object.keys(effective.values).filter(key => !completed.has(key) && key !== failed?.field);
      const fields = failed && failed.lineNo === undefined && Object.hasOwn(effective.values, failed.field) ?
        [failed.field, ...remaining] : remaining;
      const command = fields.length ? recoveryCommand(options, current.record.requestedCase, fields) : undefined;
      current.progress('fill.recovery', { completed: [...completed], failed, remaining, command });
      if (command && !options.json) {
        if (options.overrides?.length) log('复填时请按需重新传入原来的 --set 覆写。');
        if (Object.keys(options.params ?? {}).length) log('复填时请重新提供原来的 --param 导航参数。');
        if (command.includes('--url-clip')) log('复填前将原表单网址复制到剪贴板。');
        log(`可在确认目标表单状态后续填\n${current.redactor.redact(command)}`);
      }
    }
    return { exitCode: interrupted ? 130 : 1 };
  } finally {
    const failure = ['failed', 'rejected', 'unknown'].includes(current.record.status);
    if (failure && onPage && !current.redactor.sensitive && page && !page.isClosed()) {
      const screenshot = join(current.dir, 'failure.png');
      await page.screenshot({ path: screenshot, timeout: 2500 }).then(() => current.record.evidence.push(screenshot), () => undefined);
    }
    if (tracing) {
      const path = failure && !originFailure ? join(current.dir, 'trace.zip') : undefined;
      await tracing.tracing.stop({ path }).then(() => { if (path) current.record.evidence.push(path); }, () => undefined);
    }
    for (const path of current.record.evidence) {
      log(`${path.endsWith('.png') ? 'open' : 'npx playwright show-trace'} ${shellWord(path)}`);
    }
    current.save();
    current.announce();
    if (dialogListener) page?.off('dialog', dialogListener);
    if (navigationListener) page?.off('framenavigated', navigationListener);
    terminal?.stop();
    process.off('SIGINT', signal);
    await cleanup?.().catch(() => undefined);
  }
}
