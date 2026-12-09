import { randomUUID } from 'node:crypto';
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';
import type { Page } from '@playwright/test';
import { assertAuthenticated, contextOptions, defaultStatePath, launchOptions, LoginRequiredError, navigate } from './environment.ts';
import type { Environment } from './module.ts';

async function waitForLogin(page: Page): Promise<void> {
  if (page.isClosed()) throw new Error('登录窗口已关闭');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  console.log('请在窗口中完成登录和 MFA，再回到终端按 Enter。按 Ctrl+C 可取消。');
  try {
    await new Promise<void>((resolveLogin, reject) => {
      const cleaned = () => {
        page.off('close', interrupted);
        process.off('SIGINT', interrupted);
      };
      const interrupted = () => {
        cleaned();
        reject(new Error('登录流程已取消，未保存会话'));
      };
      page.once('close', interrupted);
      process.once('SIGINT', interrupted);
      terminal.once('SIGINT', interrupted);
      terminal.once('close', interrupted);
      terminal.once('line', () => {
        cleaned();
        resolveLogin();
      });
    });
  } finally {
    terminal.close();
  }
}

function sessionDestination(path: string): { file: string; root: string; folders: string[] } {
  const root = resolve('.auth');
  const file = resolve(path);
  const nested = relative(root, file);
  if (!nested || nested === '..' || nested.startsWith(`..${sep}`) || isAbsolute(nested) || !nested.endsWith('.json')) {
    throw new Error('登录会话文件必须是 .auth/ 目录下的 JSON 文件');
  }
  return { file, root, folders: nested.split(sep).slice(0, -1) };
}

async function saveState(path: string, serialized: string): Promise<void> {
  const { file, root, folders } = sessionDestination(path);
  let current = dirname(root);
  for (const folder of ['.auth', ...folders]) {
    current = join(current, folder);
    try {
      await mkdir(current, { mode: 0o700 });
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    }
    if (!(await lstat(current)).isDirectory()) throw new Error('会话文件目录不能是链接或普通文件');
  }
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, serialized, { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

interface LoginOptions {
  interact?: (page: Page) => Promise<void>;
  headless?: boolean;
}

export async function login(env: Environment, system: string, name: string, options: LoginOptions = {}): Promise<string> {
  if (!options.interact && !process.stdin.isTTY) throw new Error('人工登录需要在交互式终端运行');
  if (!env.loginDetection && !env.loginCheckUrl) {
    throw new Error('请先为环境配置受保护的 loginCheckUrl 或 loginDetection，工具需要验证会话可复用');
  }
  const path = env.storageState ?? defaultStatePath(system, name);
  sessionDestination(path);
  const launch = launchOptions(env, options.headless ?? false);
  const browser = await chromium.launch(launch);
  const fresh = { ...contextOptions(env), storageState: undefined };
  try {
    const anonymous = await browser.newContext(fresh);
    const loginPage = await anonymous.newPage();
    await loginPage.goto(new URL(env.loginUrl ?? env.baseUrl, env.baseUrl).href, {
      waitUntil: 'domcontentloaded',
      timeout: env.navigationTimeoutMs ?? 15_000,
    });
    await (options.interact ?? waitForLogin)(loginPage);
    await assertAuthenticated(loginPage, env);

    const target = new URL(env.loginCheckUrl ?? loginPage.url(), env.baseUrl);
    if (target.origin !== new URL(env.baseUrl).origin) {
      throw new Error('登录核验页面应归属当前系统，请配置该系统的 loginCheckUrl');
    }
    const state = await anonymous.storageState({ indexedDB: true });
    const control = await browser.newContext(fresh);
    try {
      const controlPage = await control.newPage();
      await navigate(controlPage, target.href, env);
      throw new Error('未登录的浏览器也能打开核验页面，请配置受保护的 loginCheckUrl 和登录探测规则');
    } catch (error) {
      if (!(error instanceof LoginRequiredError)) throw error;
    } finally {
      await control.close();
    }
    const verified = await browser.newContext({ ...fresh, storageState: state });
    await navigate(await verified.newPage(), target.href, env);
    await saveState(path, `${JSON.stringify(state)}\n`);
    return path;
  } finally {
    await browser.close();
  }
}
