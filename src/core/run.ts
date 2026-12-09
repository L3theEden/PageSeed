import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { connectAttachedPage } from './attach.ts';
import type { AttachOptions } from './attach.ts';
import { assertAuthenticated, contextOptions, launchOptions } from './environment.ts';
import { runsRoot } from './ledger.ts';
import type { Environment, PageModule, PageValues, Progress, SeedOutcome } from './module.ts';
import { createRedactor, masked } from './redact.ts';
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
}

export interface RunResult {
  exitCode: number;
  outcome?: SeedOutcome;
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
  before: Record<string, unknown>, after: Record<string, unknown>, lineNo?: number) {
  return Object.entries(fields).map(([field, specification]) => {
    const value = Object.hasOwn(input, field) ? input[field] : undefined;
    const sensitive = fieldSpec(specification).sensitive;
    return {
      field, lineNo,
      action: value === undefined ? '跳过' : value === null ? '清空' : '填写',
      before: sensitive ? masked : before[field],
      after: sensitive ? masked : after[field],
      linkedChange: value === undefined && JSON.stringify(before[field]) !== JSON.stringify(after[field]),
    };
  });
}

function observe(before: PageValues, after: PageValues, data: WorkbookCase, module: PageModule) {
  const summary = compareFields(module.schema.fields, data.values, before, after);
  const items = module.schema.items;
  if (!items || !before.items || !after.items) return summary;
  const inputs = new Map(data.items?.map(item => [item.lineNo, item.values]));
  const prior = new Map(before.items.map(item => [item.line_no, item]));
  const current = new Map(after.items.map(item => [item.line_no, item]));
  const lineNos = [...new Set([...inputs.keys(), ...prior.keys(), ...current.keys()])].sort((a, b) => a - b);
  return summary.concat(lineNos.flatMap(lineNo =>
    compareFields(items.fields, inputs.get(lineNo) ?? {}, prior.get(lineNo) ?? {}, current.get(lineNo) ?? {}, lineNo)));
}

function makeJournal(options: RunOptions, runId: string) {
  const dir = join(runsRoot, runId);
  const journal = join(dir, 'run.json');
  const redactor = createRedactor(options.module.schema);
  const write = (options.mode !== 'validate' && !options.dryRun) || options.record;
  if (write) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const record: {
    runId: string; mode: string; system: string; environment: string; module: string; status: string;
    codeVersion: string; templateVersion: number; workbook: string; requestedCase: string; redaction: { applied: boolean; sensitive: boolean };
    data?: WorkbookCase; outcome?: SeedOutcome; error?: string; evidence: string[];
    steps: { step: string; at: string; detail?: unknown }[];
  } = {
    runId, mode: options.mode, system: options.system, environment: options.environmentName, module: options.module.schema.moduleId,
    status: 'started', codeVersion: codeVersion(), templateVersion: options.module.schema.version, workbook: options.dataFile,
    requestedCase: options.caseId, redaction: { applied: true, sensitive: redactor.sensitive }, steps: [], evidence: [],
  };
  function save() {
    if (!write) return;
    writeFileSync(`${journal}.tmp`, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
    renameSync(`${journal}.tmp`, journal);
  }
  const progress: Progress = (step, detail) => {
    const safe = redactor.redact(detail);
    record.steps.push({ step, at: new Date().toISOString(), detail: safe });
    save();
    console.log(`[${step}]`, safe ?? '');
  };
  function announce() {
    if (write) console.log(`运行记录 ${journal}`);
  }
  return { dir, record, save, announce, progress, redactor };
}

function operator(page: Page) {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const lines = input[Symbol.asyncIterator]();
  let close!: () => void;
  const closed = new Promise<undefined>(resolve => { close = () => resolve(undefined); });
  const stop = () => { close(); input.close(); };
  page.once('close', stop);
  input.on('SIGINT', () => process.emit('SIGINT'));
  return {
    async ask(message: string): Promise<string | undefined> {
      console.log(message);
      const line = await Promise.race([lines.next(), closed]);
      if (!line || line.done) return closed;
      return line.value.trim();
    },
    stop,
  };
}

export async function run(options: RunOptions): Promise<RunResult> {
  const { mode, environment, module, dataFile, attach } = options;
  const firstRunId = newRunId();
  let current = makeJournal(options, firstRunId);
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  let terminal: ReturnType<typeof operator> | undefined;
  let tracing: BrowserContext | undefined;
  let interrupted = false;
  const cancellation = new AbortController();
  let onPage = false;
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
  process.once('SIGINT', signal);
  try {
    current.progress('validate.workbook');
    let data = await loadCase(options.caseId, firstRunId);
    current.redactor.collect(data);
    current.record.data = current.redactor.redact(data);
    if (mode === 'validate' || options.dryRun) {
      if (mode === 'seed') {
        if (!module.seed) throw new Error('该模块未注册独立 Seed 路径');
        assertSeedInput(data, module.schema);
      }
      console.log(JSON.stringify(current.redactor.redact(data), null, 2));
      return readOnlyStatus(options.dryRun ? 'planned' : 'valid');
    }
    if (mode === 'seed') {
      if (!module.seed) throw new Error('该模块未注册独立 Seed 路径');
      assertSeedInput(data, module.schema);
    }
    if (!attach && environment.manualLogin && !process.stdin.isTTY) throw new Error('人工登录需要交互终端');
    if (mode === 'fill') console.log(`填写前提示 ${module.autoSaveNotice}`);
    if (attach) {
      current.progress('browser.attach');
      const attached = await connectAttachedPage({ ...attach, signal: cancellation.signal });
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
        terminal = operator(page);
        await page.goto(new URL(environment.loginUrl ?? environment.baseUrl, environment.baseUrl).href);
        if (await terminal.ask('请在浏览器完成登录后，在终端按 Enter。') === undefined) throw new Error('登录期间浏览器已关闭或操作已取消');
      }
    }
    if (interrupted) {
      current.record.status = 'interrupted';
      return { exitCode: 130 };
    }
    const active = page;
    while (true) {
      current.progress(attach ? 'page.assertAttached' : 'page.open');
      if (!attach) await module.open(active, environment, options.params);
      await assertAuthenticated(active, environment);
      await module.assertReady(active);
      onPage = true;
      if (!current.redactor.sensitive && (!attach || options.trace)) {
        if (attach) console.log('附着 trace 可能录入同一上下文其他标签页，请先审查再分享。');
        await context.tracing.start({ screenshots: true, snapshots: true });
        tracing = context;
      }
      current.progress('page.fill');
      const before = await module.readValues?.(active);
      for (const [key, value] of Object.entries(before ?? {})) current.redactor.remember(key, value);
      for (const item of before?.items ?? []) {
        for (const [key, value] of Object.entries(item)) current.redactor.remember(key, value);
      }
      await module.fill(active, data, current.progress);
      const after = await module.readValues?.(active);
      if (before && after) current.progress('page.comparison', observe(before, after, data, module));
      if (mode === 'seed') {
        current.progress('seed.start');
        const outcome = await module.seed!(active, data, current.progress);
        current.record.outcome = current.redactor.redact(outcome);
        current.record.status = outcome.status;
        if (outcome.status === 'created') console.log(`已读回创建记录 ${current.redactor.redact(outcome.businessId)}`);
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
      terminal ??= operator(active);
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
      current = makeJournal({ ...options, caseId: data.caseId }, nextId);
      current.redactor.collect(data);
      current.record.data = current.redactor.redact(data);
      onPage = false;
    }
  } catch (error) {
    current.record.status = interrupted ? 'interrupted' : 'failed';
    const detail = onPage && current.redactor.sensitive ? '敏感运行中止，请在浏览器核查该步骤。' : dataError(error, module);
    current.record.error = current.redactor.redact(detail);
    console.error(`${current.record.steps.at(-1)?.step ?? 'run'} ${current.record.error}`);
    return { exitCode: interrupted ? 130 : 1 };
  } finally {
    const failure = ['failed', 'rejected', 'unknown'].includes(current.record.status);
    if (failure && onPage && !current.redactor.sensitive && page && !page.isClosed()) {
      const screenshot = join(current.dir, 'failure.png');
      await page.screenshot({ path: screenshot, timeout: 2500 }).then(() => current.record.evidence.push(screenshot), () => undefined);
    }
    if (tracing) {
      const path = failure ? join(current.dir, 'trace.zip') : undefined;
      await tracing.tracing.stop({ path }).then(() => { if (path) current.record.evidence.push(path); }, () => undefined);
    }
    current.save();
    if (attach || current.record.status !== 'filled') current.announce();
    terminal?.stop();
    process.off('SIGINT', signal);
    await cleanup?.().catch(() => undefined);
  }
}
