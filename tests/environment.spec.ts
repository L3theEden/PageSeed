import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium, expect, test } from '@playwright/test';
import { runDoctor } from '../src/core/doctor.ts';
import { contextOptions, loadEnvironment, LoginRequiredError, navigate } from '../src/core/environment.ts';
import type { Environment } from '../src/core/module.ts';
import { login } from '../src/core/session.ts';
import { startMockDemo } from './support/mock-demo.ts';

const exec = promisify(execFile);
const canLoadConfig = new URL('../src/core/environment.ts', import.meta.url).href;

async function readTestConfig(cwd: string, configFile?: string) {
  const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', `
    const { loadEnvironments } = await import(process.argv[1]);
    console.log(JSON.stringify(await loadEnvironments(process.argv[2])));
  `, canLoadConfig, ...(configFile ? [configFile] : [])], { cwd });
  return JSON.parse(stdout);
}

test('默认配置自动合并本机覆盖，显式配置保持独立', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'pageseed-config-'));
  const defaultEnv = {
    baseUrl: 'http://127.0.0.1:4400/app',
    timeZone: 'Asia/Shanghai',
    manualLogin: true,
    channel: 'chrome',
    proxy: { server: 'http://127.0.0.1:4410' },
    loginDetection: { urlPrefix: '/login' },
  };
  try {
    await mkdir(join(folder, 'config'));
    await writeFile(join(folder, 'config/environments.json'), JSON.stringify({ demo: { local: defaultEnv } }));
    await writeFile(join(folder, 'config/environments.local.json'), JSON.stringify({
      demo: { local: { timeoutMs: 15_000, ignoreHTTPSErrors: false, slowMo: 0,
        proxy: { bypass: 'localhost' }, loginDetection: { selector: '.sign-in' } } },
    }));
    await writeFile(join(folder, 'explicit.json'), JSON.stringify({ demo: { local: defaultEnv } }));
    expect((await readTestConfig(folder)).demo.local).toEqual({
      ...defaultEnv, timeoutMs: 15_000, ignoreHTTPSErrors: false, slowMo: 0,
      proxy: { server: 'http://127.0.0.1:4410', bypass: 'localhost' },
      loginDetection: { urlPrefix: 'http://127.0.0.1:4400/login', selector: '.sign-in' },
    });
    expect((await readTestConfig(folder, 'explicit.json')).demo.local).toEqual({
      ...defaultEnv, loginDetection: { urlPrefix: 'http://127.0.0.1:4400/login' },
    });
    await writeFile(join(folder, 'config/environments.local.json'), JSON.stringify({ demo: { local: { timeoutMs: -1 } } }));
    await expect(readTestConfig(folder)).rejects.toThrow(/demo\/local.*timeoutMs/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('托管登录保存 0600 会话，复用后诊断成功，失效会话明确拦截', async () => {
  const demo = await startMockDemo();
  const { baseUrl } = demo;
  const folder = await mkdtemp(join(tmpdir(), 'pageseed-login-config-'));
  const configFile = join(folder, 'explicit.json');
  const name = `test-${randomUUID()}`;
  let stateFile: string | undefined;
  try {
    const settings: Environment = {
      baseUrl,
      timeZone: 'Asia/Shanghai',
      manualLogin: false,
      loginUrl: '/login',
      loginCheckUrl: '/profile/new',
      loginDetection: { urlPrefix: '/login', selector: '[data-testid=demo-sign-in]' },
    };
    await writeFile(configFile, JSON.stringify({ demo: { [name]: settings } }));
    const env = await loadEnvironment(configFile, 'demo', name);
    expect(env.storageState).toBeUndefined();
    stateFile = await login(env, 'demo', name, {
      headless: true,
      async interact(page) {
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Demo forms', exact: true })).toBeVisible();
      },
    });
    expect((await stat(stateFile)).mode & 0o777).toBe(0o600);
    const saved = await loadEnvironment(configFile, 'demo', name);
    expect(saved.storageState).toBe(stateFile);
    expect(await runDoctor(saved, 'demo', name)).toBe(0);

    const browser = await chromium.launch();
    try {
      const context = await browser.newContext(contextOptions(saved));
      const page = await context.newPage();
      await navigate(page, `${baseUrl}/profile/new`, saved);
      await expect(page.getByRole('heading', { name: 'Profile', exact: true })).toBeVisible();
      const logout = await context.request.post(`${baseUrl}/logout`, { headers: { Origin: baseUrl }, maxRedirects: 0 });
      expect(logout.status()).toBe(303);
      await expect(navigate(page, `${baseUrl}/profile/new`, saved)).rejects.toBeInstanceOf(LoginRequiredError);
      expect(await runDoctor(saved, 'demo', name)).toBe(1);
    } finally {
      await browser.close();
    }
  } finally {
    await demo.stop();
    if (stateFile) await rm(stateFile, { force: true });
    await rm(folder, { recursive: true, force: true });
  }
});
