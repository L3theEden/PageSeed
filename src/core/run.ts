import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import type { AttachOptions } from './attach.ts';
import { formatTable } from './console-table.ts';
import { assertAuthenticated } from './environment.ts';
import { fillCase, nextFillCase } from './fill-loop.ts';
import { checkSelection, FillProtectionError, selectFill, shellWord } from './fill-selection.ts';
import type { FillSelection } from './fill-selection.ts';
import type { FieldComparison } from './highlight.ts';
import { runsRoot } from './ledger.ts';
import type { Environment, FieldProgress, PageModule, Progress, SeedOutcome, SeedPreparation } from './module.ts';
import { createOriginGuard } from './origin-guard.ts';
import { printRecovery, recoveryProgress } from './recovery.ts';
import { createRedactor, portableEvidence, portableText } from './redact.ts';
import type { redactionMemory } from './redact.ts';
import { assertAllowedOrigin, assertPageRoute, isReplayablePageUrl, parseRoutePath } from './route.ts';
import { createRunSession } from './session-lifecycle.ts';
import type { SharedRunSession } from './session-lifecycle.ts';
import {
  applyOverrides, assertCaseValid, isSensitiveWorkbookField, loadWorkbook, selectCase, sensitiveFieldIssue,
  WorkbookInputError, WorkbookValidationError,
} from './workbook.ts';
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
  sharedSession?: SharedRunSession;
  scenario?: { name: string; runId: string; stepIndex: number };
  redactionMemory?: ReturnType<typeof redactionMemory>;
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
  scenario?: RunOptions['scenario'];
  steps: { step: string; at: string; detail?: unknown; field?: FieldProgress }[];
}

export function newRunId() {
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

export function dataError(error: unknown, module: Pick<PageModule, 'schema' | 'contextFields' | 'detailContextFields'>) {
  function format({ source, message }: WorkbookInputError) {
    const keys = source.sheet === 'data' || source.override ? module.contextFields : module.detailContextFields?.[source.sheet];
    const sensitive = isSensitiveWorkbookField(module.schema, source) || source.field && keys?.includes(source.field);
    // A parser resolves even a relative --data path. Mask that component before scrubbing the whole diagnostic.
    const detail = sensitive ? new WorkbookInputError(source, sensitiveFieldIssue).message : message;
    return portableText(source.file ? detail.replaceAll(source.file, portableText(source.file)) : detail);
  }
  if (error instanceof WorkbookValidationError) {
    return [`工作簿发现 ${error.issues.length} 项问题，请修正后再运行`, ...error.issues.map(format)].join('\n');
  }
  if (error instanceof WorkbookInputError) return format(error);
  return error instanceof Error ? error.message : String(error);
}

function makeJournal(options: RunOptions, runId: string, log: (...args: unknown[]) => void,
  redactor = createRedactor(options.module.schema, options.redactionMemory, options.module)) {
  const dir = join(runsRoot, runId);
  const journal = join(dir, 'run.json');
  const write = (options.mode !== 'validate' && !options.dryRun) || options.record;
  if (write) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const record: RunReport = {
    runId, mode: options.mode, system: options.system, environment: options.environmentName, module: options.module.schema.moduleId,
    status: 'started', codeVersion: codeVersion(), templateVersion: options.module.schema.version, workbook: portableText(options.dataFile),
    requestedCase: options.caseId,
    redaction: { applied: true, sensitive: redactor.sensitive || options.sharedSession?.allowEvidence === false },
    scenario: options.scenario, steps: [], evidence: [],
  };
  function save() {
    if (!write) return;
    writeFileSync(`${journal}.tmp`, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
    renameSync(`${journal}.tmp`, journal);
  }
  const progress: Progress = (step, detail, field) => {
    const comparisons = step === 'page.comparison' ? (detail as FieldComparison[]).map(entry => ({
      ...entry, field: redactor.redact(entry.field), detail: redactor.redact(entry.detail),
      before: portableEvidence(redactor.redact(entry.before)), after: portableEvidence(redactor.redact(entry.after)),
    })) : undefined;
    const safe = comparisons ?? (step === 'fill.recovery' || detail === undefined ? redactor.redact(detail) :
      portableEvidence(redactor.redact(detail)));
    const safeField = field && { ...field, field: redactor.redact(field.field), detail: redactor.redact(field.detail) };
    const label = portableText(redactor.redact(step));
    record.steps.push({ step: label, at: new Date().toISOString(), detail: safe, field: safeField });
    save();
    if (comparisons) {
      if (!options.json) {
        log(formatTable(['字段', '动作', '填前', '填后', '联动'], comparisons.map(entry => [
          entry.detail ? `${entry.detail}[${entry.lineNo}].${entry.field}` :
            entry.lineNo === undefined ? entry.field : `${entry.lineNo}.${entry.field}`,
          entry.action, entry.before, entry.after, entry.linkedChange ? '是' : '',
        ])));
      }
    } else if (field?.stage !== 'verified') log(`[${label}]`, safe ?? '');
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
  const now = new Date();
  let preparation: SeedPreparation | void = undefined;
  let current = makeJournal(options, firstRunId, log);
  const ownedSession = options.sharedSession ? undefined : createRunSession(options, log);
  const session = options.sharedSession ?? ownedSession!;
  let lastObservedUrl: string | undefined;
  let attachedTarget: string | undefined;
  let writing = false;
  let privateAttachedUrl = false;
  const guard = createOriginGuard(attach ? environment : undefined, () => { void session.disconnect(); },
    value => {
      options.sharedSession?.assertManagedOrAttached(value);
      if (value === lastObservedUrl) return;
      lastObservedUrl = value;
      const url = new URL(value);
      privateAttachedUrl ||= !isReplayablePageUrl(url, module.urlPatterns);
      current.redactor.rememberUrl(url, module.urlPatterns);
      assertPageRoute(value, module);
      if (attachedTarget && value !== attachedTarget) {
        // Legacy static forms may add a fragment query while handling the final input.
        // Never allow another write on a changed target.
        const initial = new URL(attachedTarget);
        if (!writing || module.urlQuery || !isReplayablePageUrl(initial, module.urlPatterns) ||
            initial.origin !== url.origin || initial.search !== url.search ||
            parseRoutePath(initial).routePath !== parseRoutePath(url).routePath) {
          throw new Error('目标标签页已切换，请核对原记录。');
        }
      }
    });
  const canCollectEvidence = () => !current.record.redaction.sensitive && !privateAttachedUrl;
  let page: Page | undefined;
  let tracing: BrowserContext | undefined;
  let onPage = false;
  let effective: WorkbookCase | undefined;
  let unwatch: (() => void) | undefined;
  let recovery = recoveryProgress();
  async function loadCase(caseId: string, runId: string, redactor: ReturnType<typeof createRedactor>,
    at = runId === firstRunId ? now : new Date()) {
    const settings = { runId, timeZone: environment.timeZone, now: at };
    const selected = selectCase(await loadWorkbook(dataFile, module.schema, settings), caseId);
    redactor.collect(selected);
    const data = applyOverrides(selected, module.schema, options.overrides ?? [], settings);
    redactor.collect(data);
    return data;
  }
  function safeLookup(value: string) {
    // Keep the historical, local CLI lookup for a loopback test service only. Bundles always remove URLs.
    if (!current.redactor.sensitive && URL.canParse(value)) {
      const url = new URL(value);
      if (['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) && url.origin === new URL(environment.baseUrl).origin &&
          !url.username && !url.password && !url.hash && !/auth|token|secret|password|session|ticket|signature|code=/i.test(url.search)) {
        return value;
      }
    }
    return portableText(value);
  }
  function conclude(outcome: SeedOutcome): RunResult {
    const { redactor, record } = current;
    // Keep protocol flags typed even when the schema also masks a boolean or a field called "status".
    record.outcome = outcome.status === 'created'
      ? { ...portableEvidence(redactor.redact(outcome)), status: 'created', verified: outcome.verified }
      : outcome.status === 'rejected'
        ? { status: 'rejected', reason: portableText(redactor.redact(outcome.reason)) }
        : { status: 'unknown', reason: portableText(redactor.redact(outcome.reason)), lookup: safeLookup(redactor.redact(outcome.lookup)) };
    record.status = outcome.status;
    if (outcome.status === 'created') {
      const verdict = outcome.verified === undefined ? '未声明' : outcome.verified ? '通过' : '未通过，停止交接';
      log(`已读回创建记录 ${redactor.redact(outcome.businessId)}，独立验收${verdict}`);
      return { exitCode: outcome.verified === false ? 1 : 0, outcome };
    }
    if (record.outcome.status !== 'created') console.error(record.outcome.reason);
    if (record.outcome.status === 'unknown') console.error(`提交结果待确认，请先查询 ${record.outcome.lookup}`);
    return { exitCode: outcome.status === 'unknown' ? 2 : 1, outcome };
  }
  function readOnlyStatus(status: string) {
    current.record.status = status;
    return { exitCode: 0 };
  }
  function remember(data: WorkbookCase) {
    current.record.requestedCase = current.redactor.redact(current.record.requestedCase);
    current.record.workbook = current.redactor.redact(current.record.workbook);
    current.record.data = current.redactor.redactCase(data);
    current.record.caseName = current.redactor.redact(data.caseName);
  }
  const track: Progress = (step, detail, field) => {
    if (attach && page) {
      guard.assert(page.url());
      if (field?.stage === 'started' && page.url() !== attachedTarget) throw new Error('目标标签页已切换，停止后续填写。');
    }
    recovery.track(field);
    current.progress(step, detail, field);
  };
  try {
    current.progress('validate.workbook');
    if (mode === 'fill') checkSelection(module, selection);
    let data = await loadCase(options.caseId, firstRunId, current.redactor);
    remember(data);
    assertCaseValid(data, module.schema, mode);
    if (mode === 'seed' && !module.seed) throw new Error('该模块未注册独立 Seed 路径');
    if (mode === 'seed' && attach) throw new Error('Seed 仅允许托管会话');
    if (mode === 'seed' && module.prepareSeed) {
      current.progress('seed.prepare');
      let restoring = true;
      preparation = await module.prepareSeed(data, {
        runId: firstRunId, system: options.system, environmentName: options.environmentName,
        environment, params: Object.freeze({ ...options.params }), dryRun: Boolean(options.dryRun), now,
        async restoreInput(basis) {
          if (!restoring || basis.timeZone !== environment.timeZone || !basis.runId || !Number.isFinite(Date.parse(basis.now))) {
            throw new Error('无法恢复原始解析依据');
          }
          const restored = await loadCase(options.caseId, basis.runId, current.redactor, new Date(basis.now));
          assertCaseValid(restored, module.schema, 'seed');
          data = restored;
          remember(data);
          return restored;
        },
      }, current.progress);
      restoring = false;
      if (session.interrupted) throw new Error('已中断');
    }
    if (mode === 'validate' || options.dryRun) {
      if (mode === 'fill') {
        current.record.effectiveData = current.redactor.redactCase(selectFill(data, module, selection).effective);
        if (selection.onlyEmpty) log('--only-empty 会在读取实际页面后判定，预览只显示候选字段。');
      }
      if (mode === 'seed' && options.scenario) current.progress('scenario.deferred', '依赖实际业务编号的步骤待运行时确定。');
      if (!options.json) log(JSON.stringify(current.record.effectiveData ?? current.record.data, null, 2));
      return readOnlyStatus(options.dryRun ? 'planned' : 'valid');
    }
    if (!attach && environment.manualLogin && !process.stdin.isTTY) throw new Error('人工登录需要交互终端');
    if (attach) guard.assert(attach.url);
    else assertAllowedOrigin(environment.baseUrl, environment);
    await options.onPrepared?.(data.caseId);
    if (mode === 'fill') log(`填写前提示 ${current.redactor.redact(module.autoSaveNotice)}`);
    if (preparation?.isolated && options.sharedSession) throw new Error('该步骤要求独立上下文，不能复用共享会话');
    const { page: active, context } = await session.start(current.progress, preparation?.isolated);
    page = active;
    if (session.interrupted) {
      current.record.status = 'interrupted';
      return { exitCode: 130 };
    }
    if (attach) {
      attachedTarget = active.url();
      if (module.urlQuery && new URL(attach.url).href !== attachedTarget) {
        await session.disconnect();
        throw new Error('附着目标与指定参数网址不一致，请核对原记录');
      }
    }
    unwatch = guard.watch(active, detail => current.progress('page.dialog', detail), () => current.record.redaction.sensitive);
    if (preparation) {
      current.progress('seed.beforeOpen');
      const recovered = await preparation.beforeOpen(active);
      if (recovered) return conclude(recovered);
      if (session.interrupted) throw new Error('已中断');
    }
    while (true) {
      recovery = recoveryProgress();
      effective = undefined;
      current.progress(attach ? 'page.assertAttached' : 'page.open');
      if (!attach) await module.open(active, environment, options.params);
      const openedUrl = active.url();
      function checkTarget(url: string) {
        if (attach) guard.assert(url);
        else {
          if (url !== 'about:blank') {
            assertAllowedOrigin(url, environment);
            assertPageRoute(url, module);
          }
          if (url !== openedUrl) throw new Error('托管页面已切换，请核对记录后重新操作');
        }
      }
      checkTarget(openedUrl);
      guard.assert(active.url());
      await assertAuthenticated(active, environment);
      guard.assert(active.url());
      let identity: string | undefined;
      async function assertIdentity() {
        if (!module.readIdentity) return;
        checkTarget(active.url());
        const observed = await module.readIdentity(active).catch(() => '');
        checkTarget(active.url());
        if (!observed?.trim() || identity !== undefined && identity !== observed ||
            attach && options.sharedSession && !options.sharedSession.sameIdentity(module.schema.moduleId, observed)) {
          if (attach) await session.disconnect();
          throw new Error('无法确认同一记录和会话，已停止操作。');
        }
        identity = observed;
      }
      checkTarget(active.url());
      await assertIdentity();
      await module.assertReady(active, 'fill');
      checkTarget(active.url());
      await assertIdentity();
      guard.assert(active.url());
      if (attach) {
        const url = active.url();
        await options.onPrepared?.(data.caseId, !privateAttachedUrl && !module.readIdentity && current.redactor.redact(url) === url ? url : undefined);
      }
      onPage = true;
      if (canCollectEvidence() && (!attach || options.trace)) {
        if (attach) log('附着 trace 可能录入同一上下文其他标签页，请先审查再分享。');
        await context.tracing.start({ screenshots: true, snapshots: true });
        tracing = context;
      }
      await fillCase({
        page: active, data, options,
        assertOrigin: checkTarget, assertIdentity,
        redactor: current.redactor,
        progress: current.progress,
        track,
        onSelection(input) {
          writing = true;
          effective = input;
          if (mode === 'fill' && options.selection) current.record.effectiveData = current.redactor.redactCase(input);
        },
      });
      if (mode === 'seed') {
        checkTarget(active.url());
        await assertAuthenticated(active, environment);
        await preparation?.beforeSubmit?.(active);
        await assertIdentity();
        checkTarget(active.url());
        if (session.interrupted) throw new Error('已中断');
        current.progress('seed.start');
        let outcome: SeedOutcome;
        try {
          outcome = await module.seed!(active, data, current.progress);
        } catch {
          // A thrown submit call is not evidence that the server did not write.
          outcome = { status: 'unknown', reason: '提交中断，未取得可确认的回执', lookup: '按原始业务键核对本次提交' };
        }
        return conclude(outcome);
      }
      if (attach && active.url() !== attachedTarget) await options.onPrepared?.(data.caseId);
      current.record.status = 'filled';
      current.progress('fill.handoff');
      guard.assert(active.url());
      if (attach || options.sharedSession) return { exitCode: 0 };
      if (tracing) {
        await tracing.tracing.stop();
        tracing = undefined;
      }
      current.announce();
      let nextId: string | undefined;
      let nextRedactor = createRedactor(module.schema, undefined, module);
      const next = await nextFillCase(ownedSession!.input(active), async caseId => {
        nextId = newRunId();
        nextRedactor = createRedactor(module.schema, undefined, module);
        const candidate = await loadCase(caseId, nextId, nextRedactor);
        assertCaseValid(candidate, module.schema, 'fill');
        return candidate;
      }, error => console.error(nextRedactor.redact(dataError(error, module))));
      if (!next || !nextId) return { exitCode: session.interrupted ? 130 : 0 };
      data = next;
      current = makeJournal({ ...options, caseId: data.caseId }, nextId, log, nextRedactor);
      remember(data);
      effective = undefined;
      onPage = false;
      await options.onPrepared?.(data.caseId);
    }
  } catch (error) {
    current.record.status = session.interrupted ? 'interrupted' : 'failed';
    if (attach && page && !guard.failure) {
      try {
        guard.assert(page.url());
      } catch {
        // The origin failure takes precedence over the page error below.
      }
    }
    if (attach && guard.failure) await options.onPrepared?.(options.caseId);
    const detail = guard.failure?.message ?? (page && current.record.redaction.sensitive && !(error instanceof FillProtectionError) ?
      '敏感运行中止，请在浏览器核查该步骤。' : dataError(error, module));
    current.record.error = portableText(current.redactor.redact(detail.replaceAll(dataFile, portableText(dataFile))));
    console.error(`${current.record.steps.at(-1)?.step ?? 'run'} ${current.record.error}`);
    if (mode === 'fill' && effective && !session.interrupted && !guard.failure) {
      const recoveryOptions = attach && page ? {
        ...options, attach: { ...attach, url: page.url() },
      } : options;
      const details = recovery.describe(recoveryOptions, effective.caseId, effective);
      current.progress('fill.recovery', details);
      if (details.command && !options.json) printRecovery(details.command, recoveryOptions, log, current.redactor.redact);
    }
    return { exitCode: session.interrupted ? 130 : 1 };
  } finally {
    try {
      try {
        await preparation?.dispose?.();
      } catch {
        current.progress('seed.disposeFailed', '清理失败，请保留检查点并人工核对，禁止重复提交。');
      }
      const failure = ['failed', 'rejected', 'unknown'].includes(current.record.status) ||
        current.record.outcome?.status === 'created' && current.record.outcome.verified === false;
      if (failure && onPage && !guard.failure && canCollectEvidence() && page && !page.isClosed()) {
        try {
          guard.assert(page.url());
          const image = await page.screenshot({ timeout: 2500 });
          guard.assert(page.url());
          if (canCollectEvidence()) {
            const screenshot = join(current.dir, 'failure.png');
            writeFileSync(screenshot, image);
            current.record.evidence.push(screenshot);
          }
        } catch {
          // The page can close or navigate while recovery evidence is captured.
        }
      }
      if (tracing) {
        const path = failure && !guard.failure && canCollectEvidence() ? join(current.dir, 'trace.zip') : undefined;
        await tracing.tracing.stop({ path }).then(() => { if (path) current.record.evidence.push(path); }, () => undefined);
      }
      for (const path of current.record.evidence) {
        log(`${path.endsWith('.png') ? 'open' : 'npx playwright show-trace'} ${shellWord(path)}`);
      }
      current.save();
      current.announce();
    } finally {
      unwatch?.();
      await ownedSession?.stop();
    }
  }
}
