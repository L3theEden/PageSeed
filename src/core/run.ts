import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import type { Environment, PageModule, Progress } from './module.ts';
import { loadWorkbook, selectCase } from './workbook.ts';
import type { WorkbookCase } from './workbook.ts';

export interface RunOptions {
  mode: 'validate' | 'fill' | 'seed';
  system: string;
  environmentName: string;
  environment: Environment;
  module: PageModule;
  dataFile: string;
  caseId: string;
}

function waitForOperator(page: Page, prompt: string): Promise<'enter' | 'closed'> {
  console.log(prompt);
  if (page.isClosed()) return Promise.resolve('closed');
  return new Promise(resolve => {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const close = () => finish('closed');
    function finish(result: 'enter' | 'closed') {
      page.off('close', close);
      process.off('SIGINT', close);
      terminal.close();
      resolve(result);
    }
    page.once('close', close);
    process.once('SIGINT', close);
    terminal.once('SIGINT', close);
    terminal.once('line', () => finish('enter'));
    // Redirected stdin may hit EOF. The visible browser remains available until it closes.
  });
}

export async function run(options: RunOptions): Promise<number> {
  const { mode, system, environmentName, environment, module, dataFile, caseId } = options;
  const runId = `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID()}`;
  const dir = join('output', 'runs', runId);
  const journal = join(dir, 'run.json');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const result: {
    runId: string; mode: string; system: string; environment: string; module: string;
    templateVersion: number; workbook: string; requestedCase: string; status: string;
    data?: WorkbookCase; outcome?: unknown; error?: string; evidence?: string[];
    steps: { step: string; at: string; detail?: unknown }[];
  } = {
    runId, mode, system, environment: environmentName, module: module.schema.moduleId,
    templateVersion: module.schema.version, workbook: dataFile, requestedCase: caseId,
    status: 'started', steps: [],
  };
  function save() {
    writeFileSync(`${journal}.tmp`, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
    renameSync(`${journal}.tmp`, journal);
  }
  const progress: Progress = (step, detail) => {
    result.steps.push({ step, at: new Date().toISOString(), detail });
    save();
    console.log(`[${step}]`, detail ?? '');
  };
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  let tracing = false;
  try {
    progress('validate.workbook');
    const data = selectCase(await loadWorkbook(dataFile, module.schema), caseId);
    result.data = data;
    if (mode === 'validate') {
      result.status = 'valid';
      console.log(`数据有效 ${data.caseId}（${data.source.sheet}!${data.source.row}）`);
      return 0;
    }
    if (mode === 'seed' && !module.seed) throw new Error('该模块未注册独立 Seed 路径');
    if (environment.manualLogin && !process.stdin.isTTY) throw new Error('人工登录需要交互终端');
    if (mode === 'fill') console.log(`填写前提示 ${module.autoSaveNotice}`);
    progress('browser.launch');
    browser = await chromium.launch({ headless: mode !== 'fill' && !environment.manualLogin });
    context = await browser.newContext({ storageState: environment.storageState, timezoneId: environment.timeZone });
    context.setDefaultTimeout(8000);
    context.setDefaultNavigationTimeout(15000);
    await context.tracing.start({ screenshots: true, snapshots: true });
    tracing = true;
    page = await context.newPage();
    if (environment.manualLogin) {
      progress('browser.login');
      await page.goto(environment.baseUrl);
      if (await waitForOperator(page, '请在浏览器完成登录后，在终端按 Enter。') === 'closed') {
        throw new Error('登录期间浏览器已关闭或操作已取消');
      }
    }
    progress('page.open');
    await module.open(page, environment);
    progress('page.fill');
    await module.fill(page, data, progress);
    if (mode === 'fill') {
      result.status = 'filled';
      progress('fill.handoff');
      console.log(`运行记录 ${journal}`);
      await waitForOperator(page, '填写完成。现在可在同一窗口继续操作。结束时在终端按 Enter，或关闭该页面。');
      return 0;
    }
    progress('seed.start');
    const outcome = await module.seed!(page, data, progress);
    result.outcome = outcome;
    result.status = outcome.status;
    if (outcome.status === 'created') {
      console.log(`已读回创建记录 ${outcome.businessId}`);
      return 0;
    }
    console.error(outcome.reason);
    if (outcome.status === 'unknown') console.error(`提交结果待确认。请先使用查询线索，避免重复提交。${outcome.lookup}`);
    return outcome.status === 'unknown' ? 2 : 1;
  } catch (error) {
    result.status = 'failed';
    result.error = error instanceof Error ? error.message : String(error);
    console.error(`${result.steps.at(-1)?.step ?? 'run'} ${result.error}`);
    return 1;
  } finally {
    const failure = ['failed', 'rejected', 'unknown'].includes(result.status);
    result.evidence = [];
    if (failure && page && !page.isClosed()) {
      const path = join(dir, 'failure.png');
      await page.screenshot({ path, timeout: 2500 }).then(() => result.evidence!.push(path), () => undefined);
    }
    if (tracing && context) {
      const path = failure ? join(dir, 'trace.zip') : undefined;
      await context.tracing.stop({ path }).then(() => { if (path) result.evidence!.push(path); }, () => undefined);
    }
    save();
    await browser?.close().catch(() => undefined);
    if (result.status !== 'filled') console.log(`运行记录 ${journal}`);
  }
}
