import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { connectAttachedPage } from '../src/core/attach.ts';
import type { Environment, PageModule } from '../src/core/module.ts';
import { runScenario } from '../src/core/scenario.ts';
import { initTemplate } from '../src/core/template.ts';
import { profileModule } from '../src/systems/demo/modules/profile/page.ts';
import { reservePort, startMockDemo } from './support/mock-demo.ts';

// In-process scenarios use PageSeed's trace lifecycle on their own contexts.
test.use({ trace: 'off' });

const runFile = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const profile = { ...profileModule, dataFile: fileURLToPath(new URL('../data/demo/profile.xlsx', import.meta.url)) };
const first = { module: 'profile', caseId: 'PROFILE_001' };

function options(baseUrl: string, module: PageModule = profile) {
  const environment = { baseUrl, manualLogin: false, timeZone: 'Asia/Shanghai' };
  return {
    system: 'demo', name: 'test-scenario', mode: 'seed' as const, defaultEnv: 'primary', environment,
    resolveEnvironment: (_name: string): Environment => environment,
    getModule: (id: string) => id === module.schema.moduleId ? module : undefined,
    json: true, noHighlight: true,
  };
}

test('场景 CLI 离线预览应用参数，JSON 与台账关联同一步骤', async ({}, info) => {
  const cwd = info.outputPath('workspace');
  await mkdir(join(cwd, 'data/demo'), { recursive: true });
  await copyFile(profile.dataFile, join(cwd, 'data/demo/profile.xlsx'));
  const configuration = join(cwd, 'settings.json');
  await writeFile(configuration, JSON.stringify({ demo: { offline: {
    baseUrl: 'http://127.0.0.1:1', timeZone: 'Asia/Shanghai', manualLogin: true,
    storageState: join(cwd, 'missing-storage.json'),
  } } }));

  const { stdout, stderr } = await runFile(process.execPath, [cli, 'seed', '--system', 'demo', '--env', 'offline',
    '--config', configuration, '--scenario', 'profile-delivery', '--case', 'PROFILE_002', '--param', 'probe=offline',
    '--set', 'display_name=Scenario Offline', '--dry-run', '--record', '--json'], { cwd, timeout: 15_000 });
  const result = JSON.parse(stdout) as Awaited<ReturnType<typeof runScenario>>;
  expect(stderr).not.toMatch(/browser\.(launch|attach|login)/);
  expect(result).toMatchObject({ scenario: 'profile-delivery', scenarioRunId: expect.any(String), exitCode: 0 });
  expect(result.steps).toHaveLength(1);
  const [step] = result.steps;
  expect(step).toMatchObject({ module: 'profile', requestedCase: 'PROFILE_002', status: 'planned',
    data: { values: { display_name: 'Scenario Offline' } },
    scenario: { name: result.scenario, runId: result.scenarioRunId, stepIndex: 1 },
  });
  expect(JSON.parse(await readFile(join(cwd, 'output/runs', step!.runId, 'run.json'), 'utf8'))).toEqual(step);
});

test('场景按环境复用页面并隔离角色 Cookie、时区与启动配置', async ({ baseURL }, info) => {
  const launches: { browser: Browser; context: BrowserContext; page: Page; cookie: string; zone: string; role?: string; param?: string }[] = [];
  const common = options(baseURL!);
  async function roleEnvironment(role: string, timeZone: string, slowMo?: number): Promise<Environment> {
    const storageState = info.outputPath(`${role}.json`);
    await writeFile(storageState, JSON.stringify({ origins: [], cookies: [{
      name: 'fixture-role', value: role, domain: new URL(baseURL!).hostname, path: '/',
      expires: -1, httpOnly: true, secure: false, sameSite: 'Lax',
    }] }));
    return { ...common.environment, role, timeZone, storageState, slowMo };
  }
  const [primary, second, slow] = await Promise.all([
    roleEnvironment('primary', 'Asia/Shanghai'), roleEnvironment('second', 'UTC'), roleEnvironment('slow', 'UTC', 1),
  ]);
  const environments = new Map([['primary', primary], ['second', second], ['slow', slow]]);
  const module: PageModule = {
    ...profile,
    async open(page, environment, params) {
      await profile.open(page, environment);
      const context = page.context();
      const role = (await context.cookies()).find(cookie => cookie.name === 'fixture-role');
      launches.push({ browser: context.browser()!, context, page, cookie: role?.value ?? '',
        zone: await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), role: environment.role,
        param: params?.marker });
      if (launches.length === 1) await context.addCookies([{ ...role!, value: 'primary-updated' }]);
    },
    async seed() { return { status: 'created', businessId: 'fixture', evidence: {} }; },
  };
  const result = await runScenario({ ...common, environment: primary, resolveEnvironment: name => environments.get(name)!,
    getModule: () => module, params: { marker: 'default' },
    async scenario(ctx) {
      for (const [env, marker] of [[undefined, 'first'], ['second', 'second'], [undefined, 'third'], ['slow', 'slow']]) {
        const result = await ctx.seed({ ...first, env, params: { marker: marker! } });
        if (result.exitCode) return result.exitCode;
      }
      return 0;
    },
  });
  expect(result.exitCode, JSON.stringify(result.steps.map(step => step.error))).toBe(0);
  expect(result.steps.map(step => step.scenario?.stepIndex)).toEqual([1, 2, 3, 4]);
  expect(launches.map(({ cookie, zone, role, param }) => ({ cookie, zone, role, param }))).toEqual([
    { cookie: 'primary', zone: 'Asia/Shanghai', role: 'primary', param: 'first' },
    { cookie: 'second', zone: 'UTC', role: 'second', param: 'second' },
    { cookie: 'primary-updated', zone: 'Asia/Shanghai', role: 'primary', param: 'third' },
    { cookie: 'slow', zone: 'UTC', role: 'slow', param: 'slow' },
  ]);
  const [a, b, c, d] = launches;
  expect(a!.browser).toBe(b!.browser);
  expect(a!.context).not.toBe(b!.context);
  expect(a!.context).toBe(c!.context);
  expect(a!.page).toBe(c!.page);
  expect(d!.browser).not.toBe(a!.browser);
  expect(launches.every(({ browser }) => !browser.isConnected())).toBe(true);
});

test('只填场景两种 Seed 入口均在页面操作前拒绝', async ({ baseURL }) => {
  for (const entry of ['seed', 'step'] as const) {
    let resolved = false;
    const result = await runScenario({ ...options(baseURL!), mode: 'fill', getModule() { resolved = true; return profile; },
      async scenario(ctx) {
        await (entry === 'seed' ? ctx.seed(first) : ctx.step({ ...first, mode: 'seed' }));
        return 0;
      },
    });
    expect(result.exitCode).toBe(1);
    expect(result.error).toMatch(/只填不提交.*禁止执行 seed/);
    expect(result.steps).toEqual([]);
    expect(resolved).toBe(false);
  }
});

test('前一步 Seed 结果未知后熔断，场景吞掉异常也保留退出码 2', async ({ baseURL }) => {
  let submits = 0;
  const lookup = `${baseURL}/api/profiles?correlation_ref=scenario-unknown`;
  const result = await runScenario({ ...options(baseURL!, { ...profile, async seed() {
    submits++;
    return { status: 'unknown', reason: '测试提交回执丢失', lookup };
  } }), async scenario(ctx) {
    const previous = await ctx.seed(first);
    expect(previous.exitCode).toBe(2);
    expect(previous.outcome).toMatchObject({ status: 'unknown', lookup });
    await expect(ctx.seed(first)).rejects.toThrow(/未知|先查询/);
    return 0;
  } });
  expect(result.exitCode).toBe(2);
  expect(result.steps).toHaveLength(1);
  expect(result.steps[0]).toMatchObject({ status: 'unknown', outcome: { status: 'unknown', lookup } });
  expect(submits).toBe(1);
});

test('场景 SIGINT 停止后续步骤，关闭托管进程且返回 130', async ({ baseURL }) => {
  let managed: Browser | undefined;
  let submitted = false;
  const result = await runScenario({ ...options(baseURL!, {
    ...profile,
    async fill(page) {
      managed = page.context().browser()!;
      process.emit('SIGINT');
      await page.getByTestId('display_name').fill('Interrupted');
    },
    async seed() {
      submitted = true;
      return { status: 'created', businessId: 'unexpected', evidence: {} };
    },
  }), async scenario(ctx) {
    await ctx.seed(first);
    await ctx.seed(first);
    return 0;
  } });
  expect(result.exitCode).toBe(130);
  expect(result.steps.map(step => step.status)).toEqual(['interrupted']);
  expect(managed?.isConnected()).toBe(false);
  expect(submitted).toBe(false);
});

test('具名明细敏感值跨步骤、跨角色传递时，台账与 URL 查询线索也脱敏', async ({ baseURL }, info) => {
  const marker = '样例 memo & phrase';
  const encoded = new URLSearchParams({ reference: marker }).toString();
  const moduleId = 'sensitive-detail';
  const schema = { moduleId, version: 1, fields: {},
    details: { supporting: { fields: { comment: { kind: 'text', sensitive: true } } } },
  } as const;
  const dataFile = await initTemplate(info.outputPath('scenario-details.xlsx'), schema, {
    rows: [{ case_id: 'CASE' }], details: { supporting: [{ case_id: 'CASE', line_no: 1, comment: marker }] },
  });
  const later: PageModule = { ...profile,
    async seed() { return { status: 'rejected', reason: `fixture: ${encoded}` }; },
  };
  const sensitive: PageModule = { ...profile, schema, dataFile, async fill() {},
    async seed(_page, row) {
      return { status: 'created', businessId: 'receipt', evidence: { forwarded: row.details?.supporting?.[0]?.values.comment } };
    },
  };
  const common = options(baseURL!);
  const result = await runScenario({ ...common, getModule: id => id === moduleId ? sensitive : later,
    resolveEnvironment: () => ({ ...common.environment, role: 'reader' }), async scenario(ctx) {
      const previous = await ctx.seed({ module: moduleId, caseId: 'CASE' });
      expect(previous.outcome).toMatchObject({ status: 'created', evidence: { forwarded: marker } });
      return (await ctx.seed({ ...first, env: 'reader' })).exitCode;
    },
  });
  expect(result.exitCode).toBe(1);
  expect(result.steps.map(step => step.status)).toEqual(['created', 'rejected']);
  expect(result.steps[0]?.data?.details?.supporting?.[0]).toMatchObject({ lineNo: 1, values: { comment: '[已脱敏]' } });
  expect(result.steps[1]).toMatchObject({ redaction: { sensitive: true }, evidence: [],
    outcome: { reason: 'fixture: reference=[已脱敏]' },
  });
  for (const step of result.steps) {
    const journal = await readFile(join('output/runs', step.runId, 'run.json'), 'utf8');
    expect(journal).not.toContain(marker);
    expect(journal).not.toContain(encoded);
  }
});

test('附着场景在 CDP 前拒绝同时允许和阻止的源', async ({ baseURL }) => {
  let requests = 0;
  const server = createServer((_, response) => { requests++; response.writeHead(500).end(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('测试 CDP 端口初始化失败');
  try {
    const common = options(baseURL!);
    const origin = new URL(baseURL!).origin;
    const environment = { ...common.environment, allowedOrigins: [origin], blockedOrigins: [origin] };
    const result = await runScenario({ ...common, mode: 'fill', environment,
      attach: { url: `${origin}/profile/new`, cdpUrl: `http://127.0.0.1:${address.port}`, environment },
      async scenario(ctx) { return (await ctx.fill(first)).exitCode; },
    });
    expect(result.exitCode).toBe(1);
    expect(result.error ?? result.steps[0]?.error).toMatch(/禁止|拦截|阻止/);
    expect(requests).toBe(0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('附着场景复用原标签页且拒绝更换会话，零提交并保留人工窗口', async ({ baseURL, playwright }, info) => {
  const directory = info.outputPath('browser');
  await mkdir(directory, { recursive: true });
  const browser = await playwright.chromium.launchPersistentContext(directory, { args: ['--remote-debugging-port=0'] });
  try {
    const [port] = (await readFile(join(directory, 'DevToolsActivePort'), 'utf8')).split('\n');
    const url = `${baseURL}/profile/new`;
    const [page] = browser.pages();
    await page!.goto(url);
    let submissions = 0;
    page!.on('request', request => { if (request.method() === 'POST') submissions++; });
    const visited: Page[] = [];
    const common = options(baseURL!, { ...profile,
      async assertReady(page) { visited.push(page); await profile.assertReady(page); },
    });
    const result = await runScenario({ ...common, mode: 'fill',
      attach: { url, cdpUrl: `http://127.0.0.1:${port}`, environment: common.environment },
      resolveEnvironment: () => ({ ...common.environment, storageState: 'another-role.json' }),
      async scenario(ctx) {
        const previous = await ctx.fill(first);
        if (previous.exitCode) return previous.exitCode;
        const next = await ctx.fill({ ...first, caseId: 'PROFILE_002' });
        if (next.exitCode) return next.exitCode;
        return (await ctx.fill({ ...first, env: 'another-role' })).exitCode;
      },
    });
    expect(result.exitCode).toBe(1);
    expect(result.error ?? result.steps.at(-1)?.error).toMatch(/附着.*(切换|环境)|切换.*附着/);
    expect(result.steps.slice(0, 2).map(step => step.status)).toEqual(['filled', 'filled']);
    expect(visited).toHaveLength(2);
    expect(visited[0]).toBe(visited[1]);
    expect(submissions).toBe(0);
    await expect(page!.getByTestId('employee_code')).toHaveValue('000528');
    await page!.getByTestId('note').fill('仍由用户接手');
    await expect(page!.getByTestId('note')).toHaveValue('仍由用户接手');
  } finally {
    await browser.close();
  }
});

test('附着页面导航到禁止来源后，场景断开连接且后续步骤无法操作', async ({ baseURL, playwright }, info) => {
  const directory = info.outputPath('browser');
  await mkdir(directory, { recursive: true });
  const browser = await playwright.chromium.launchPersistentContext(directory, { args: ['--remote-debugging-port=0'] });
  try {
    const [port] = (await readFile(join(directory, 'DevToolsActivePort'), 'utf8')).split('\n');
    const url = `${baseURL}/profile/new`;
    const blocked = new URL(url);
    blocked.hostname = 'localhost';
    const [page] = browser.pages();
    await page!.goto(url);
    let fills = 0;
    const common = options(baseURL!, { ...profile,
      async fill(active) {
        fills++;
        await active.goto(blocked.href);
      },
    });
    const environment = { ...common.environment, allowedOrigins: [blocked.origin], blockedOrigins: [blocked.origin] };
    const result = await runScenario({ ...common, mode: 'fill', environment,
      attach: { url, cdpUrl: `http://127.0.0.1:${port}` }, async scenario(ctx) {
        await ctx.fill(first);
        return (await ctx.fill(first)).exitCode;
      },
    });
    expect(result.exitCode).toBe(1);
    expect(result.steps.map(step => step.status)).toEqual(['failed', 'failed']);
    expect(result.steps[0]?.error).toContain('blockedOrigins');
    expect(fills).toBe(1);
    expect(page!.isClosed()).toBe(false);
    await expect(page!).toHaveURL(blocked.href);
  } finally {
    await browser.close();
  }
});

test('托管多步填写只提示一次登录，末步保留页面直到人工交接', async ({}, info) => {
  const path = info.outputPath('managed-scenario.mjs');
  const cwd = info.outputPath('workspace');
  await mkdir(cwd, { recursive: true });
  const port = await reservePort();
  const service = await startMockDemo();
  await writeFile(path, `
    import { chromium } from ${JSON.stringify(new URL('../node_modules/@playwright/test/index.mjs', import.meta.url).href)};
    import { runScenario } from ${JSON.stringify(new URL('../src/core/scenario.ts', import.meta.url).href)};
    import { profileModule } from ${JSON.stringify(new URL('../src/systems/demo/modules/profile/page.ts', import.meta.url).href)};
    // Use piped Enter in the harness and keep the test window in headless Chromium.
    Object.defineProperty(process.stdin, 'isTTY', { value: true });
    const launch = chromium.launch.bind(chromium);
    chromium.launch = options => launch({ ...options, headless: true, args: ['--remote-debugging-port=${port}'] });
    const environment = { baseUrl: process.argv[2], timeZone: 'Asia/Shanghai', manualLogin: true,
      loginUrl: '/login', loginDetection: { urlPrefix: '/login' } };
    const result = await runScenario({ name: 'managed-fill-test', system: 'demo', mode: 'fill', defaultEnv: 'local',
      environment, resolveEnvironment: () => environment,
      getModule: () => ({ ...profileModule, dataFile: ${JSON.stringify(profile.dataFile)} }),
      noHighlight: true, json: true,
      async scenario(ctx) {
        const first = await ctx.fill({ module: 'profile', caseId: 'PROFILE_001' });
        if (first.exitCode) return first.exitCode;
        return (await ctx.fill({ module: 'profile', caseId: 'PROFILE_002' })).exitCode;
      },
    });
    console.log(JSON.stringify(result));
    process.exitCode = result.exitCode;
  `);
  const child = spawn(process.execPath, [path, service.baseUrl], { cwd, stdio: 'pipe' });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
  child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
  const closed = once(child, 'close');
  const cdpUrl = `http://127.0.0.1:${port}`;
  try {
    await expect.poll(() => stderr).toContain('请在浏览器完成登录后');
    const login = await connectAttachedPage({ cdpUrl, url: `${service.baseUrl}/login` });
    try {
      await login.page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(login.page.getByRole('heading', { name: 'Demo forms', exact: true })).toBeVisible();
    } finally {
      await login.disconnect();
    }
    child.stdin.write('\n');
    await expect.poll(() => stderr.split('[fill.handoff]').length - 1).toBe(2);
    expect(stderr.split('请在浏览器完成登录后').length - 1).toBe(1);
    expect(stderr).not.toContain('输入下一条 case_id');
    const form = await connectAttachedPage({ cdpUrl, url: `${service.baseUrl}/profile/new` });
    try {
      await expect(form.page.getByTestId('employee_code')).toHaveValue('000528');
      await form.page.getByTestId('note').fill('人工复核');
      expect(child.exitCode).toBeNull();
    } finally {
      await form.disconnect();
    }
    child.stdin.end('\n');
    const [code] = await closed;
    expect(code, stderr).toBe(0);
    const result = JSON.parse(stdout) as Awaited<ReturnType<typeof runScenario>>;
    expect(result.steps.map(step => step.status)).toEqual(['filled', 'filled']);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await closed;
    await service.stop();
  }
});

test('A02 附着场景跨步骤和就绪期间换记录时，禁止写入新对象并保留原窗口', async ({ baseURL, playwright }, info) => {
  const directory = info.outputPath('browser');
  const browser = await playwright.chromium.launchPersistentContext(directory, { args: ['--remote-debugging-port=0'] });
  try {
    const [port] = (await readFile(join(directory, 'DevToolsActivePort'), 'utf8')).split('\n');
    const page = browser.pages()[0]!;
    const url = baseURL + '/profile/new?tab=detail&ref=PrivateFirst';
    for (const change of ['during-ready', 'between-identities', 'between-routes']) {
      await page.goto(url);
      let identity = 'PrivateFirst';
      const edited: string[] = [];
      const common = options(baseURL!, {
        ...profile, urlQuery: { tab: 'detail' },
        async readIdentity(active) { return change === 'between-routes' ? 'constant' : identity; },
        async assertReady(active) {
          await profile.assertReady(active);
          if (change === 'during-ready') identity = 'PrivateOther';
        },
        async fill(active, data) {
          edited.push(identity);
          await active.getByTestId('employee_code').fill(String(data.values.employee_code));
        },
      });
      const result = await runScenario({ ...common, mode: 'fill',
        attach: { url, cdpUrl: 'http://127.0.0.1:' + port },
        async scenario(ctx) {
          const step = { ...first, selection: { only: ['employee_code'] } };
          const previous = await ctx.fill(step);
          if (previous.exitCode || change === 'during-ready') return previous.exitCode;
          if (change === 'between-routes') await page.evaluate(() => history.replaceState(null, '', '?tab=detail&ref=PrivateOther'));
          identity = 'PrivateOther';
          return (await ctx.fill({ ...step, caseId: 'PROFILE_002' })).exitCode;
        },
      });
      expect(result.exitCode, change).toBe(1);
      expect(edited).toEqual(change === 'during-ready' ? [] : ['PrivateFirst']);
      expect(JSON.stringify(result)).not.toMatch(/PrivateFirst|PrivateOther/);
      expect(page.isClosed()).toBe(false);
      if (change !== 'during-ready') await expect(page.getByTestId('employee_code')).toHaveValue('000271');
    }
  } finally {
    await browser.close();
  }
});
