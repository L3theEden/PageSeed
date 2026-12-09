import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';
import type { Page } from '@playwright/test';
import { connectAttachedPage } from './attach.ts';
import { contextOptions, launchOptions } from './environment.ts';
import type { Progress } from './module.ts';
import type { RunOptions } from './run.ts';

function operator(page: Page, log: (...args: unknown[]) => void) {
  const input = createInterface({ input: process.stdin, output: process.stderr });
  const lines = input[Symbol.asyncIterator]();
  let close!: () => void;
  const closed = new Promise<undefined>(resolve => { close = () => resolve(undefined); });
  const stop = () => {
    page.off('close', stop);
    close();
    input.close();
  };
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

  async function start(progress: Progress) {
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
    const context = await browser.newContext(contextOptions(environment));
    context.setDefaultTimeout(environment.timeoutMs ?? 8000);
    context.setDefaultNavigationTimeout(environment.navigationTimeoutMs ?? 15000);
    const page = await context.newPage();
    cancellation.signal.throwIfAborted();
    if (environment.manualLogin) {
      progress('browser.login');
      const prompt = input(page);
      await page.goto(new URL(environment.loginUrl ?? environment.baseUrl, environment.baseUrl).href);
      if (await prompt.ask('请在浏览器完成登录后，在终端按 Enter。') === undefined) {
        throw new Error('登录期间浏览器已关闭或操作已取消');
      }
    }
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
