import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { connectAttachedPage } from '../src/core/attach.ts';
import type { Environment, PageModule } from '../src/core/module.ts';
import { assertAllowedOrigin, parseOriginList, resolveByUrl } from '../src/core/route.ts';

const execute = promisify(execFile);
const cliPath = resolve('src/cli.ts');
const configModule = new URL('../src/core/environment.ts', import.meta.url).href;
const routeModule = new URL('../src/core/route.ts', import.meta.url).href;

const environment: Environment = {
  baseUrl: 'https://uat.example.invalid/app',
  timeZone: 'Asia/Shanghai',
  manualLogin: false,
  allowedOrigins: ['https://forms.example.invalid'],
};

function pageModule(moduleId: string, ...urlPatterns: string[]): PageModule {
  return {
    schema: { moduleId, version: 1, fields: {} }, dataFile: `${moduleId}.xlsx`, urlPatterns,
    autoSaveNotice: '', async open() {}, async assertReady() {}, async fill() {},
  };
}

function createRegistry(...modules: PageModule[]) {
  return new Map([['fixture', new Map(modules.map(module => [module.schema.moduleId, module]))]]);
}

test('URL 按来源和路径选路，通配、环境歧义与显式选择有确定语义', () => {
  const modules = createRegistry(pageModule('profile', '/profile/new', '/profile/*/edit'), pageModule('order', '/order/**'));
  const environments = { fixture: { local: environment } };
  const found = resolveByUrl('https://forms.example.invalid:443/profile/32/edit?from=local#current', environments, modules);
  expect(found).toMatchObject({ system: 'fixture', env: 'local', module: 'profile', pageModule: { dataFile: 'profile.xlsx' } });
  expect(resolveByUrl('https://uat.example.invalid/order/1/items/2', environments, modules).module).toBe('order');
  for (const url of ['/profile/newer', '/profile/32/sub/edit', '/profile//edit']) {
    expect(() => resolveByUrl(`https://uat.example.invalid${url}`, environments, modules)).toThrow(/--module/);
  }
  expect(() => resolveByUrl('https://uat.example.invalid.evil.invalid/profile/new', environments, modules)).toThrow('未匹配已配置环境');

  const duplicateEnvironments = { fixture: { local: environment, second: environment } };
  expect(() => resolveByUrl('https://uat.example.invalid/profile/new', duplicateEnvironments, modules))
    .toThrow(/fixture\/local.*fixture\/second/);
  expect(resolveByUrl('https://uat.example.invalid/profile/new', duplicateEnvironments, modules, { env: 'second' }).env).toBe('second');

  const overlapping = createRegistry(pageModule('profile', '/profile/new'), pageModule('other', '/profile/**'));
  expect(() => resolveByUrl('https://uat.example.invalid/profile/new', environments, overlapping)).toThrow(/匹配多个模块.*profile.*other/);
  expect(resolveByUrl('https://uat.example.invalid/profile/new', environments, overlapping, { module: 'other' }).module).toBe('other');
});

test('来源配置标准化为协议主机端口，禁止路径、凭证和通配', () => {
  expect(parseOriginList(['https://FORMS.example.invalid:443/', 'https://forms.example.invalid', 'http://localhost:4173/'], 'allowedOrigins'))
    .toEqual(['https://forms.example.invalid', 'http://localhost:4173']);
  for (const bad of ['https://forms.example.invalid/app', 'https://forms.example.invalid?', 'https://forms.example.invalid#',
    'https://*.example.invalid', 'https://username@forms.example.invalid', 'file:///private/form']) {
    expect(() => parseOriginList([bad], 'allowedOrigins')).toThrow('allowedOrigins');
  }
  const deniedBase = { ...environment, blockedOrigins: ['https://uat.example.invalid'] };
  expect(() => assertAllowedOrigin('https://uat.example.invalid/page', deniedBase)).toThrow('命中 blockedOrigins');
  expect(() => assertAllowedOrigin('https://forms.example.invalid/page', deniedBase)).not.toThrow();
});

test('全局拒绝项经本机覆盖和独立 --config 保持生效', async ({}, info) => {
  const folder = info.outputPath('settings');
  await mkdir(join(folder, 'config'), { recursive: true });
  await writeFile(join(folder, 'config/environments.json'), JSON.stringify({
    _defaults: { blockedOrigins: ['https://global.example.invalid'] },
    fixture: { local: { ...environment, allowedOrigins: ['https://global.example.invalid'], blockedOrigins: ['https://local.example.invalid'] } },
  }));
  await writeFile(join(folder, 'config/environments.local.json'), JSON.stringify({
    _defaults: { blockedOrigins: ['https://other.example.invalid'] },
    fixture: { local: { blockedOrigins: [] } },
  }));
  await writeFile(join(folder, 'alternate.json'), JSON.stringify({
    _defaults: { blockedOrigins: ['https://alternate-deny.example.invalid'] },
    alternate: { lab: { ...environment, allowedOrigins: ['https://global.example.invalid'], blockedOrigins: [] } },
  }));

  const { stdout } = await execute(process.execPath, ['--input-type=module', '-e', `
    const { loadEnvironments } = await import(process.argv[1]);
    const { assertAllowedOrigin, resolveByUrl } = await import(process.argv[2]);
    const all = await loadEnvironments();
    const explicit = await loadEnvironments('alternate.json');
    let refusal;
    let explicitRefusal;
    try { resolveByUrl('https://other.example.invalid/path', all, new Map()); }
    catch (error) { refusal = error.message; }
    try { assertAllowedOrigin('https://global.example.invalid/path', explicit.alternate.lab); }
    catch (error) { explicitRefusal = error.message; }
    console.log(JSON.stringify({ systems: Object.keys(all), denied: all.fixture.local.blockedOrigins, refusal,
      explicitSystems: Object.keys(explicit), explicitDenied: explicit.alternate.lab.blockedOrigins, explicitRefusal }));
  `, configModule, routeModule], { cwd: folder });
  expect(JSON.parse(stdout)).toEqual({
    systems: ['fixture'],
    denied: ['https://global.example.invalid', 'https://other.example.invalid', 'https://local.example.invalid'],
    refusal: expect.stringContaining('blockedOrigins'),
    explicitSystems: ['alternate'],
    explicitDenied: ['https://global.example.invalid', 'https://other.example.invalid', 'https://alternate-deny.example.invalid'],
    explicitRefusal: expect.stringContaining('blockedOrigins'),
  });
});

async function openServer(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', ready);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('测试服务未绑定 HTTP 端口');
  return { url: `http://127.0.0.1:${address.port}`, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

test('连接前拒绝未知及黑名单来源，CDP 零请求', async () => {
  let hits = 0;
  const cdp = await openServer((_request, response) => { hits++; response.end(); });
  try {
    const guarded = { ...environment, blockedOrigins: ['https://uat.example.invalid'] };
    await expect(connectAttachedPage({ cdpUrl: cdp.url, url: 'https://uat.example.invalid/page', environment: guarded }))
      .rejects.toThrow('命中 blockedOrigins');
    await expect(connectAttachedPage({ cdpUrl: cdp.url, url: 'https://wrong.example.invalid/page', environment: guarded }))
      .rejects.toThrow('未列入当前环境');
    expect(hits).toBe(0);
  } finally {
    await cdp.close();
  }
});

test('CLI 从网址自动选路并复用已有普通、隐私标签，拒绝跨域重定向写入', async ({ baseURL, playwright }, info) => {
  const demo = baseURL!;
  const folder = await mkdtemp(join(tmpdir(), 'pageseed-v11-routing-'));
  const settings = join(folder, 'config/environments.json');
  await mkdir(join(folder, 'config'), { recursive: true });
  await mkdir(join(folder, 'data/demo'), { recursive: true });
  await copyFile(resolve('data/demo/profile.xlsx'), join(folder, 'data/demo/profile.xlsx'));
  const profile = join(folder, 'browser-profile');
  const browser = await playwright.chromium.launchPersistentContext(profile, { args: ['--remote-debugging-port=0'] });
  const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
  const cdpUrl = `http://127.0.0.1:${port}`;
  const owner = await playwright.chromium.connectOverCDP(cdpUrl, { noDefaults: true });
  const redirect = await openServer((_request, response) => {
    response.writeHead(302, { location: `${demo}/profile/new?guard=redirected` }).end();
  });
  try {
    const run = (args: string[]) => execute(process.execPath, [cliPath, 'fill', ...args], { cwd: folder, timeout: 15_000 });
    const configure = (baseUrl: string, blockedOrigins: string[] = []) => writeFile(settings, JSON.stringify({
      _defaults: { blockedOrigins },
      demo: { local: { baseUrl, timeZone: 'Asia/Shanghai', cdpUrl } },
    }));
    await configure(demo);
    const standard = browser.pages()[0]!;
    const normalUrl = `${demo}/profile/new?login=regular`;
    await standard.goto(normalUrl);
    await standard.getByTestId('display_name').fill('普通页已有值');
    await run(['--url', normalUrl, '--case', 'PROFILE_002']);
    await expect(standard.getByTestId('employee_code')).toHaveValue('000528');
    await expect(standard.getByTestId('display_name')).not.toHaveValue('普通页已有值');

    const isolated = await owner.newContext();
    const privatePage = await isolated.newPage();
    const privateUrl = `${demo}/profile/new?login=private`;
    await privatePage.goto(privateUrl);
    await run(['--url', privateUrl, '--case', 'PROFILE_001']);
    await expect(privatePage.getByTestId('employee_code')).toHaveValue('000271');
    await expect(standard.getByTestId('employee_code')).toHaveValue('000528');
    await isolated.close();

    await configure(redirect.url, [demo]);
    await expect(run(['--url', normalUrl, '--case', 'PROFILE_001'])).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining('blockedOrigins'),
    });
    await expect(standard.getByTestId('employee_code')).toHaveValue('000528');
    await expect(run(['--url', `${redirect.url}/profile/new`, '--case', 'PROFILE_001', '--open-if-missing'])).rejects.toMatchObject({
      code: 1, stderr: expect.stringContaining('blockedOrigins'),
    });
    const redirected = browser.pages().find(page => page.url().endsWith('?guard=redirected'));
    expect(redirected).toBeDefined();
    await expect(redirected!.getByTestId('employee_code')).not.toHaveValue('000271');
    await info.attach('route-guard-results', {
      body: JSON.stringify({ normal: 'filled', incognito: 'filled', blockedOrigin: 'unchanged', blockedRedirect: 'unchanged' }),
      contentType: 'application/json',
    });
  } finally {
    await owner.close();
    await browser.close();
    await redirect.close();
    await rm(folder, { recursive: true, force: true });
  }
});
