import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { connectAttachedPage } from './attach.ts';
import type { AttachOptions } from './attach.ts';
import { contextOptions, launchOptions } from './environment.ts';
import type { Environment, Progress } from './module.ts';
import { assertAllowedOrigin } from './route.ts';
import type { RunOptions } from './run.ts';

function operator(page: Page, log: (...args: unknown[]) => void, finishOnEof = false) {
  if (page.isClosed() || finishOnEof && (process.stdin.readableEnded || process.stdin.destroyed)) return {
    ask: async () => undefined,
    stop() {},
  };
  const input = createInterface({ input: process.stdin, output: process.stderr });
  const lines = input[Symbol.asyncIterator]();
  let close!: () => void;
  const closed = new Promise<undefined>(resolve => { close = () => resolve(undefined); });
  const stop = () => {
    page.off('close', stop);
    input.off('close', close);
    close();
    input.close();
  };
  page.once('close', stop);
  if (finishOnEof) input.once('close', close);
  input.on('SIGINT', () => process.emit('SIGINT'));
  return {
    async ask(message: string): Promise<string | undefined> {
      log(message);
      const line = await Promise.race([lines.next(), closed]);
      if (!line || line.done) return finishOnEof ? undefined : closed;
      return line.value.trim();
    },
    stop,
  };
}

async function openContext(browser: Browser, environment: Environment, isolated = false) {
  const context = await browser.newContext({ ...contextOptions(environment), ...(isolated && { serviceWorkers: 'block' }) });
  context.setDefaultTimeout(environment.timeoutMs ?? 8000);
  context.setDefaultNavigationTimeout(environment.navigationTimeoutMs ?? 15000);
  return { context, page: await context.newPage() };
}

async function manualLogin(page: Page, environment: Environment, input: ReturnType<typeof operator>, progress: Progress) {
  progress('browser.login');
  await page.goto(new URL(environment.loginUrl ?? environment.baseUrl, environment.baseUrl).href);
  if (await input.ask('请在浏览器完成登录后，在终端按 Enter。') === undefined) {
    throw new Error('登录期间浏览器已关闭或操作已取消');
  }
}

export function createRunSession(options: Pick<RunOptions, 'attach' | 'environment' | 'mode'>, log: (...args: unknown[]) => void) {
  const { attach, environment, mode } = options;
  const cancellation = new AbortController();
  let terminal: ReturnType<typeof operator> | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  let closing: Promise<void> | undefined;

  function disconnect() {
    if (cleanup) return closing ??= cleanup().catch(() => undefined);
  }

  function signal() {
    cancellation.abort(new Error('已中断'));
    terminal?.stop();
    void disconnect();
  }

  function input(page: Page) {
    return terminal ??= operator(page, log);
  }

  async function start(progress: Progress, isolated = false) {
    cancellation.signal.throwIfAborted();
    if (attach) {
      progress('browser.attach');
      const attached = await connectAttachedPage({ ...attach, environment, signal: cancellation.signal });
      cleanup = attached.disconnect;
      return { page: attached.page, context: attached.page.context() };
    }

    progress('browser.launch');
    const browser = await chromium.launch(launchOptions(environment, mode !== 'fill' && !environment.manualLogin));
    cleanup = () => browser.close();
    cancellation.signal.throwIfAborted();
    const { context, page } = await openContext(browser, environment, isolated);
    cancellation.signal.throwIfAborted();
    if (environment.manualLogin) await manualLogin(page, environment, input(page), progress);
    return { page, context };
  }

  process.once('SIGINT', signal);
  return {
    start,
    input,
    disconnect,
    get interrupted() { return cancellation.signal.aborted; },
    async stop() {
      terminal?.stop();
      process.off('SIGINT', signal);
      await disconnect();
    },
  };
}

export interface SharedRunSession {
  start(progress: Progress): Promise<{ context: BrowserContext; page: Page }>;
  assertManagedOrAttached(url: string): void;
  sameIdentity(module: string, identity: string): boolean;
  disconnect(): Promise<void> | undefined;
  readonly interrupted: boolean;
  readonly allowEvidence: boolean;
}

type AttachedPage = Awaited<ReturnType<typeof connectAttachedPage>>;

export class ScenarioSessionPool {
  private readonly cancellation = new AbortController();
  private readonly browsers = new Map<string, Promise<Browser>>();
  private readonly sessions = new Map<string, { context: BrowserContext; page: Page }>();
  private sensitive = false;
  private attached?: Promise<AttachedPage>;
  private pinnedUrl?: string;
  private readonly identities = new Map<string, string>();
  private terminal?: ReturnType<typeof operator>;
  private closing?: Promise<void>;
  private readonly environment: Environment;
  private readonly attach: AttachOptions | undefined;
  private readonly log: (...args: unknown[]) => void;

  constructor(environment: Environment, attach: AttachOptions | undefined, log: (...args: unknown[]) => void) {
    this.environment = environment;
    this.attach = attach;
    this.log = log;
    process.on('SIGINT', this.interrupt);
  }

  get interrupted() { return this.cancellation.signal.aborted; }

  private interrupt = () => {
    this.cancellation.abort(new Error('已中断'));
    void this.disconnect();
  };

  private disconnect(): Promise<void> {
    this.terminal?.stop();
    return this.closing ??= Promise.allSettled([
      ...[...this.browsers.values()].map(launch => launch.then(browser => browser.close())),
      this.attached?.then(attached => attached.disconnect()),
    ]).then(() => undefined);
  }

  async stop() {
    try {
      await this.disconnect();
    } finally {
      process.off('SIGINT', this.interrupt);
    }
  }

  private async prompt(page: Page, ask: (input: ReturnType<typeof operator>) => Promise<unknown>) {
    this.cancellation.signal.throwIfAborted();
    const input = this.terminal = operator(page, this.log, true);
    try {
      await ask(input);
    } finally {
      input.stop();
      this.terminal = undefined;
    }
  }

  async handoff(env: string) {
    const active = this.sessions.get(env);
    if (!active || active.page.isClosed()) return;
    await active.page.bringToFront();
    await this.prompt(active.page, input => input.ask('场景填写完成。可在窗口继续操作，按 Enter 或关闭页面结束。'));
  }

  private async startManaged(env: string, environment: Environment, progress: Progress) {
    this.cancellation.signal.throwIfAborted();
    if (this.closing) throw new Error('场景会话已关闭');
    const existing = this.sessions.get(env);
    if (existing) {
      if (existing.page.isClosed()) throw new Error('场景页面已关闭');
      progress('browser.reuse');
      return existing;
    }
    if (environment.manualLogin && !process.stdin.isTTY) throw new Error('人工登录需要交互终端');
    // Keep desktop sessions visible so a seed scenario can hand off its final fill step.
    const headless = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
    const options = launchOptions(environment, headless && !environment.manualLogin);
    const key = JSON.stringify([options.channel, options.headless, options.slowMo,
      options.proxy?.server, options.proxy?.bypass, options.proxy?.username, options.proxy?.password]);
    let launch = this.browsers.get(key);
    if (!launch) {
      progress('browser.launch');
      launch = chromium.launch(options);
      this.browsers.set(key, launch);
    }
    const browser = await launch;
    this.cancellation.signal.throwIfAborted();
    const active = await openContext(browser, environment);
    try {
      this.cancellation.signal.throwIfAborted();
      if (environment.manualLogin) {
        await active.page.bringToFront();
        await this.prompt(active.page, input => manualLogin(active.page, environment, input, progress));
      }
      this.sessions.set(env, active);
      return active;
    } catch (error) {
      await active.context.close().catch(() => undefined);
      throw error;
    }
  }

  private async startAttached(attach: AttachOptions, assert: (url: string) => void, progress: Progress) {
    this.cancellation.signal.throwIfAborted();
    if (this.closing) throw new Error('场景会话已关闭');
    assert(attach.url);
    if (!this.attached) {
      progress('browser.attach');
      this.attached = connectAttachedPage({ ...attach, environment: this.environment, signal: this.cancellation.signal });
    } else progress('browser.reuse');
    const { page } = await this.attached;
    assert(page.url());
    this.pinnedUrl ??= page.url();
    if (this.pinnedUrl !== page.url()) {
      await this.disconnect();
      throw new Error('附着场景的原标签页已切换，停止后续操作。');
    }
    return { page, context: page.context() };
  }

  step(env: string, environment: Environment, sensitive: boolean): SharedRunSession {
    const attach = this.attach;
    this.sensitive ||= sensitive;
    const pool = this;
    function assert(url: string) {
      if (!attach) return;
      assertAllowedOrigin(url, pool.environment);
      if (environment !== pool.environment) assertAllowedOrigin(url, environment);
    }
    return {
      start(progress) {
        return attach ? pool.startAttached(attach, assert, progress) : pool.startManaged(env, environment, progress);
      },
      assertManagedOrAttached: assert,
      sameIdentity(module, identity) {
        if (!pool.identities.has(module)) pool.identities.set(module, identity);
        return pool.identities.get(module) === identity;
      },
      disconnect: () => pool.disconnect(),
      get interrupted() { return pool.interrupted; },
      get allowEvidence() { return !pool.sensitive; },
    };
  }
}
