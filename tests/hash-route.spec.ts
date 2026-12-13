import { execFile } from 'node:child_process';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { PlaywrightWorkerArgs, TestInfo } from '@playwright/test';
import { connectAttachedPage } from '../src/core/attach.ts';
import { readLastRun, writeLastRun } from '../src/core/last-run.ts';
import type { LastRun } from '../src/core/last-run.ts';
import type { Environment, PageModule } from '../src/core/module.ts';
import { recoveryProgress } from '../src/core/recovery.ts';
import { matchesPageUrl, parseRoutePath, resolveByUrl } from '../src/core/route.ts';
import type { RunOptions } from '../src/core/run.ts';
import type { WorkbookCase } from '../src/core/workbook.ts';

const execute = promisify(execFile);
const cli = resolve('src/cli.ts');
const origin = 'https://forms.example.invalid';
const environment: Environment = { baseUrl: origin, timeZone: 'UTC', manualLogin: false };
const privatePaths = [
  '/#/order/new?token=QuerySecret', '/#access_token=OAuthSecret', '/#/access_token=OAuthSecret',
  '/?token=OuterQuerySecret#/order/new', '/#/order/new%3Ftoken%3DEncodedSecret',
  '/#/order/new%253Ftoken%253DDoubleEncodedSecret',
];

test.use({ trace: 'off', screenshot: 'off' });

function pageModule(moduleId: string, ...urlPatterns: string[]): PageModule {
  return {
    schema: { moduleId, version: 1, fields: { code: { kind: 'text', label: 'Code' } } },
    urlPatterns,
    autoSaveNotice: '',
    async open() {},
    async assertReady() {},
    async fill() {},
  };
}

async function launchBrowser(playwright: PlaywrightWorkerArgs['playwright'], info: TestInfo) {
  const context = await playwright.chromium.launchPersistentContext(info.outputPath('cdp-profile'), {
    args: ['--remote-debugging-port=0'],
  });
  try {
    const [port] = (await readFile(info.outputPath('cdp-profile', 'DevToolsActivePort'), 'utf8')).split('\n');
    return { context, cdpUrl: `http://127.0.0.1:${port}` };
  } catch (error) {
    await context.close();
    throw error;
  }
}

test('Hash 选路分别匹配外层路径和子路由，兼容 History 锚点并校验 pattern', () => {
  const target = `${origin}/#/filings/42/section/a?tab=1`;
  expect(parseRoutePath(new URL(target))).toEqual({
    pathname: '/', hashPath: '/filings/42/section/a', hashQuery: '?tab=1', routePath: '/#/filings/42/section/a',
  });
  expect(parseRoutePath(`${origin}/portal/?locale=zh#/filings/42?tab=1`)).toEqual({
    pathname: '/portal/', hashPath: '/filings/42', hashQuery: '?tab=1', routePath: '/portal/#/filings/42',
  });
  const anchor = `${origin}/order/new#section-2`;
  expect(parseRoutePath(anchor)).toEqual({ pathname: '/order/new', routePath: '/order/new' });
  expect(parseRoutePath(`${origin}/order/new#access_token=opaque-secret`)).toEqual({
    pathname: '/order/new', routePath: '/order/new',
  });
  expect(matchesPageUrl(target, ['/#/filings/*/section/a'])).toBe(true);
  expect(matchesPageUrl(target, ['/'])).toBe(false);
  expect(matchesPageUrl(target, ['/#/filings/*/section/b'])).toBe(false);
  expect(matchesPageUrl(`${origin}/portal/#/filings/42/section/a?tab=1`, ['/portal/#/filings/**'])).toBe(true);
  expect(matchesPageUrl(`${origin}/portal/#/filings`, ['/portal/#/filings/**'])).toBe(true);
  expect(matchesPageUrl(`${origin}/portal#/order/new`, ['/portal#/order/new'])).toBe(true);
  expect(matchesPageUrl(`${origin}/portal/#/order/new`, ['/portal#/order/new'])).toBe(false);
  expect(matchesPageUrl(anchor, ['/order/new'])).toBe(true);
  expect(matchesPageUrl(anchor, ['/#/order/new'])).toBe(false);
  for (const invalid of ['/a#top', '/a#/b#/c', '/a#/b?tab=1', '/a#/b\\c', 'a#/b']) {
    expect(() => matchesPageUrl(target, [invalid])).toThrow(/urlPatterns/);
  }

  const modules = [pageModule('landing', '/'), pageModule('section-a', '/#/filings/*/section/a'),
    pageModule('portal', '/portal/#/filings/**'), pageModule('order', '/order/new')];
  const systems = new Map([['fixture', new Map(modules.map(module => [module.schema.moduleId, module]))]]);
  const environments = { fixture: { lab: environment } };
  expect(resolveByUrl(target, environments, systems).module).toBe('section-a');
  expect(resolveByUrl(`${origin}/portal/#/filings/42/section/b?tab=1`, environments, systems).module).toBe('portal');
  expect(resolveByUrl(`${origin}/#notice`, environments, systems).module).toBe('landing');
  expect(resolveByUrl(anchor, environments, systems).module).toBe('order');
  expect(() => resolveByUrl(`${origin}/#/unregistered`, environments, systems)).toThrow('网址未匹配已注册模块');
});

test('探针保存和比较 Hash 路由结构，不输出动态段、查询值、OAuth 令牌或字段值', async ({ baseURL, playwright }, info) => {
  const { context, cdpUrl } = await launchBrowser(playwright, info);
  const hashQuery = 'signature=WaveProbe%2BSecret';
  const id = 'FLG-48372';
  const url = `${baseURL}/portal/?outer=PrivateOuter#/filings/${id}/section-a?${hashQuery}`;
  const config = info.outputPath('probe-config.json');
  const baseline = info.outputPath('baseline.json');
  const run = (target: string, ...args: string[]) => execute(process.execPath, [
    cli, 'probe', '--url', target, '--config', config, '--json', ...args,
  ], { timeout: 10_000 });
  try {
    const page = context.pages()[0]!;
    await page.route('**/portal/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<h1></h1><form><input data-testid="initial"><select><option>Public option</option></select></form>',
    }));
    await page.goto(url);
    await page.evaluate(({ id, hashQuery }) => {
      const signature = new URLSearchParams(hashQuery).get('signature')!;
      document.title = `section-a ${id} ${location.hash} ${signature}`;
      document.querySelector('h1')!.textContent = `Structure section-a ${id} ${signature}`;
      const input = document.querySelector('input')!;
      input.setAttribute('placeholder', `${hashQuery} ${location.search}`);
      input.value = 'PrivateFormValue';
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
      Object.defineProperty(input, 'value', {
        get() { document.body.dataset.valueRead = 'yes'; return descriptor.get!.call(this); },
        set: descriptor.set,
      });
      document.querySelector('option')!.value = signature;
    }, { id, hashQuery });
    const requests: string[] = [];
    page.on('request', request => { requests.push(request.method()); });
    await writeFile(config, JSON.stringify({
      fixture: { lab: { ...environment, baseUrl: baseURL, cdpUrl } },
    }));
    const { stdout, stderr } = await run(url, '--save', baseline);
    const saved = await readFile(baseline, 'utf8');
    const expectedRoute = {
      pathname: '/portal/#/filings/…/section-a',
      urlPattern: '/portal/#/filings/*/section-a',
    };
    expect(JSON.parse(stdout)).toMatchObject({
      ...expectedRoute, title: expect.stringContaining('section-a'),
      headings: [expect.objectContaining({ label: expect.stringContaining('Structure section-a') })],
    });
    expect(JSON.parse(saved)).toEqual({ ...JSON.parse(stdout), schemaVersion: 1 });
    const privateValues = /FLG-48372|WaveProbe(?:%2B|\+)Secret|PrivateOuter|PrivateFormValue/;
    expect(stdout + stderr + saved).not.toMatch(privateValues);

    await page.evaluate(() => {
      const field = document.createElement('input');
      field.dataset.testid = 'new-field';
      document.querySelector('form')!.append(field);
    });
    const changed = await run(url, '--diff', baseline);
    expect(JSON.parse(changed.stdout)).toMatchObject({
      ...expectedRoute, diff: { added: [expect.objectContaining({ testId: 'new-field' })], removed: [] },
    });
    expect(changed.stdout + changed.stderr).not.toMatch(privateValues);
    expect(await page.locator('body').getAttribute('data-value-read')).toBeNull();
    expect(page.url()).toBe(url);

    const oauthUrl = `${baseURL}/portal/?outer=PrivateOuter#access_token=OAuthPrivate%2BValue&state=PrivateState`;
    await page.goto(oauthUrl);
    await page.evaluate(() => {
      const fragment = new URLSearchParams(location.hash.slice(1));
      document.title = `Login ${location.hash} ${fragment.get('access_token')}`;
      document.querySelector('h1')!.textContent = `Callback ${fragment.get('state')}`;
      document.querySelector('option')!.value = fragment.get('access_token')!;
    });
    const oauthFile = info.outputPath('oauth.json');
    const oauth = await run(oauthUrl, '--save', oauthFile);
    expect(JSON.parse(oauth.stdout)).toMatchObject({ pathname: '/portal/', urlPattern: '/portal/' });
    expect(oauth.stdout + oauth.stderr + await readFile(oauthFile, 'utf8')).not.toMatch(/OAuthPrivate|PrivateState/);

    const encodedUrl = `${baseURL}/portal/?outer=PrivateOuter#/order/new%253Ftoken%253DDoubleEncodedSecret`;
    await page.goto(encodedUrl);
    await page.evaluate(() => {
      const hash = decodeURIComponent(decodeURIComponent(location.hash));
      document.title = `Order ${new URLSearchParams(hash.split('?')[1]).get('token')}`;
      document.querySelector('h1')!.textContent = hash;
    });
    const encodedFile = info.outputPath('encoded.json');
    const encoded = await run(encodedUrl, '--save', encodedFile);
    expect(JSON.parse(encoded.stdout)).toMatchObject({ pathname: '/portal/#/order/…', urlPattern: '/portal/#/order/*' });
    expect(encoded.stdout + encoded.stderr + await readFile(encodedFile, 'utf8')).not.toContain('DoubleEncodedSecret');
    expect(requests).toEqual([]);
  } finally {
    await context.close();
  }
});

test('附着使用 Hash 路径前缀，歧义提示能区分子路由并脱敏', async ({ baseURL, playwright }, info) => {
  const { context, cdpUrl } = await launchBrowser(playwright, info);
  try {
    const first = context.pages()[0]!;
    const second = await context.newPage();
    const firstUrl = `${baseURL}/#/filings/FLG-48372/section-a?token=FirstPrivateToken`;
    const secondUrl = `${baseURL}/#/filings/FLG-59483/section-b?token=SecondPrivateToken`;
    await Promise.all([first.goto(firstUrl), second.goto(secondUrl)]);
    await first.evaluate(() => { document.title = 'Chapter A FirstPrivateToken FLG-48372'; });
    await second.evaluate(() => { document.title = 'Chapter B SecondPrivateToken FLG-59483'; });
    const options = { cdpUrl, environment: { ...environment, baseUrl: baseURL! }, url: `${baseURL}/#/filings/` };
    const ambiguous = connectAttachedPage(options);
    await expect(ambiguous).rejects.toThrow('多个标签页匹配');
    await expect(ambiguous).rejects.toThrow(/#\/filings\/…\/section-a\?…/);
    await expect(ambiguous).rejects.toThrow(/#\/filings\/…\/section-b\?…/);
    await expect(ambiguous).rejects.not.toThrow(/FLG-48372|FLG-59483|FirstPrivateToken|SecondPrivateToken/);

    const attachment = await connectAttachedPage({ ...options, title: 'Chapter B' });
    try {
      expect(attachment.page.url()).toBe(secondUrl);
    } finally {
      await attachment.disconnect();
    }
    await expect(connectAttachedPage({ ...options, url: `${options.url}?token=FirstPrivateToken` }))
      .rejects.toThrow('未找到匹配的已打开标签页');
    const blocked = connectAttachedPage({
      ...options, cdpUrl: 'invalid',
      environment: { ...options.environment, blockedOrigins: [baseURL!] },
    });
    await expect(blocked).rejects.toThrow('命中 blockedOrigins');
    expect(context.pages().map(page => page.url())).toEqual([firstUrl, secondUrl]);

    const exactPath = `${baseURL}/#/isolated`;
    await Promise.all([first.goto(`${exactPath}&alternate`), second.goto(`${exactPath}#alternate`)]);
    await expect(connectAttachedPage({ ...options, url: exactPath })).rejects.toThrow('未找到匹配的已打开标签页');

    const exactQuery = `${exactPath}?tab=reviews`;
    await first.goto(`${exactQuery}&theme=night`);
    const queryAttachment = await connectAttachedPage({ ...options, url: exactQuery });
    try {
      expect(queryAttachment.page.url()).toBe(`${exactQuery}&theme=night`);
    } finally {
      await queryAttachment.disconnect();
    }
  } finally {
    await context.close();
  }
});

test('last 保留无查询 Hash 路由，含凭证或参数的路由清除旧记录', async ({}, info) => {
  const filename = info.outputPath('last.json');
  const last: LastRun = {
    mode: 'fill', system: 'fixture', env: 'lab', module: 'order', dataFile: 'fixture.xlsx',
    caseId: 'CASE_1', cdpUrl: 'http://127.0.0.1:9222', url: `${origin}/portal/#/order/new`,
  };
  expect(await writeLastRun(last, filename)).toBe(true);
  expect(await readLastRun(filename)).toEqual(last);
  expect((await stat(filename)).mode & 0o777).toBe(0o600);
  for (const path of privatePaths) {
    expect(await writeLastRun(last, filename)).toBe(true);
    expect(await writeLastRun({ ...last, url: origin + path }, filename)).toBe(false);
    await expect(stat(filename)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readLastRun(filename)).rejects.toThrow('没有可复跑的记录');
  }
});

test('续填命令保留干净的 Hash 路由，参数和 OAuth 片段只能从剪贴板提供', () => {
  const dataFile = 'fixture.xlsx';
  const caseId = 'CASE_1';
  const workbook: WorkbookCase = { caseId, values: { code: 'CODE' }, source: { file: dataFile, row: 2, sheet: 'cases' } };
  const options: RunOptions = {
    mode: 'fill', system: 'fixture', environmentName: 'lab', environment, module: pageModule('order'),
    dataFile, caseId, attach: { url: `${origin}/#/order/new`, cdpUrl: 'http://127.0.0.1:9222' },
  };
  const recovery = recoveryProgress();
  const clean = recovery.describe(options, caseId, workbook);
  expect(clean.command).toContain(`--url '${origin}/#/order/new'`);
  expect(clean.command).not.toContain('--url-clip');
  for (const path of privatePaths) {
    const attach = { ...options.attach!, url: origin + path };
    const unsafe = recovery.describe({ ...options, attach }, caseId, workbook);
    expect(unsafe.command).toContain('--url-clip');
    expect(unsafe.command).not.toMatch(/--url |Secret|access_token/);
  }
});

test('CLI 能复跑干净 Hash 标签页，日志与运行记录省略 Hash 参数和 OAuth 值', async ({ baseURL, playwright }, info) => {
  const { context, cdpUrl } = await launchBrowser(playwright, info);
  const config = info.outputPath('fill-config.json');
  const last = info.outputPath('output', '.last-run.json');
  const run = (...args: string[]) => execute(process.execPath, [cli, ...args, '--json'], {
    cwd: info.outputDir, timeout: 12_000,
  });
  const fill = (url: string, caseId: string, ...args: string[]) => run(
    'fill', '--url', url, '--module', 'profile', '--config', config, '--data', resolve('data/demo/profile.xlsx'),
    '--case', caseId, '--no-highlight', ...args,
  );
  try {
    await writeFile(config, JSON.stringify({ demo: { local: { ...environment, baseUrl: baseURL, cdpUrl } } }));
    const page = context.pages()[0]!;
    const cleanUrl = `${baseURL}/profile/new#/profile/new`;
    await page.goto(cleanUrl);
    const submissions: string[] = [];
    page.on('request', request => { if (request.method() === 'POST') submissions.push(request.url()); });
    const initial = await fill(cleanUrl, 'PROFILE_002', '--only', 'employee_code');
    expect(JSON.parse(initial.stdout).runs[0]).toMatchObject({ status: 'filled' });
    await expect(page.getByTestId('employee_code')).toHaveValue('000528');
    expect((await readLastRun(last)).url).toBe(cleanUrl);
    await page.getByTestId('employee_code').fill('000000');
    const replay = await run('last', '--case', 'PROFILE_001');
    expect(JSON.parse(replay.stdout).runs[0]).toMatchObject({ status: 'filled', requestedCase: 'PROFILE_001' });
    await expect(page.getByTestId('employee_code')).toHaveValue('000271');
    expect(page.url()).toBe(cleanUrl);

    const journal = (runId: string) => readFile(info.outputPath('output', 'runs', runId, 'run.json'), 'utf8');
    const nextHash = '#/profile/new?tenant=lab&token%3DRelocatedPrivateToken';
    await page.evaluate(hash => {
      document.querySelector('[data-testid="display_name"]')!.addEventListener('input', () => {
        history.replaceState(null, '', hash);
        const params = new URLSearchParams(decodeURIComponent(location.hash).split('?')[1]);
        alert(`Moved ${params.get('token')}`);
      }, { once: true });
    }, nextHash);
    const moved = await fill(cleanUrl, 'PROFILE_002', '--only', 'display_name');
    const movedRun = JSON.parse(moved.stdout).runs[0];
    expect(page.url()).toBe(`${baseURL}/profile/new${nextHash}`);
    expect(movedRun).toMatchObject({ status: 'filled', steps: expect.arrayContaining([
      expect.objectContaining({ step: 'page.dialog', detail: expect.objectContaining({ message: 'Moved [已脱敏]' }) }),
    ]) });
    expect(moved.stdout + moved.stderr + await journal(movedRun.runId)).not.toContain('RelocatedPrivateToken');

    await page.goto(`${cleanUrl}?token=PrivateFillToken`);
    await page.evaluate(() => {
      const token = new URLSearchParams(location.hash.split('?')[1]).get('token')!;
      document.title = `Profile ${token}`;
      document.querySelector('[data-testid="display_name"]')!.addEventListener('input', () => {
        document.querySelector<HTMLTextAreaElement>('[data-testid="note"]')!.readOnly = true;
        alert(`Confirm ${token}`);
      }, { once: true });
    });
    const failed = await fill(page.url(), 'PROFILE_002', '--only', 'display_name,note', '--set', 'note=Recovery check',
      '--title', 'PrivateFillToken', '--trace').catch((error: unknown) => {
      expect(error).toMatchObject({ code: 1, stdout: expect.any(String), stderr: expect.any(String) });
      return error as { stdout: string; stderr: string };
    });
    const failedRun = JSON.parse(failed.stdout).runs[0];
    expect(failedRun).toMatchObject({
      status: 'failed', evidence: [],
      steps: expect.arrayContaining([
        expect.objectContaining({ step: 'page.dialog', detail: expect.objectContaining({ message: 'Confirm [已脱敏]' }) }),
        expect.objectContaining({
          step: 'fill.recovery', detail: expect.objectContaining({ command: expect.stringContaining('--url-clip') }),
        }),
      ]),
    });
    expect(failed.stdout + failed.stderr + await journal(failedRun.runId)).not.toContain('PrivateFillToken');
    expect(await readdir(info.outputPath('output', 'runs', failedRun.runId))).toEqual(['run.json']);
    await expect(readLastRun(last)).rejects.toThrow('没有可复跑的记录');

    await page.goto(`${baseURL}/profile/new#access_token%3DPrivateOAuthValue&state=lab`);
    await page.evaluate(() => {
      const warning = document.createElement('p');
      warning.setAttribute('role', 'alert');
      warning.textContent = `Callback ${new URLSearchParams(decodeURIComponent(location.hash.slice(1))).get('access_token')}`;
      document.querySelector('form')!.append(warning);
    });
    const oauth = await fill(page.url(), 'PROFILE_002', '--only', 'employee_code');
    const oauthRun = JSON.parse(oauth.stdout).runs[0];
    expect(oauthRun).toMatchObject({ status: 'filled', steps: expect.arrayContaining([
      expect.objectContaining({ step: '页面告警', detail: 'Callback [已脱敏]' }),
    ]) });
    expect(oauth.stdout + oauth.stderr + await journal(oauthRun.runId)).not.toContain('PrivateOAuthValue');
    await expect(readLastRun(last)).rejects.toThrow('没有可复跑的记录');
    expect(submissions).toEqual([]);
  } finally {
    await context.close();
  }
});

test('A02 参数按键取内层优先、解码后精确比较，歧义与冲突不选模块', () => {
  const patterns = ['/portal/#/requests/*', '/requests/*'];
  const query = { tab: 'detail', view: { startsWith: 'team-', except: ['team-summary'] } };
  const detail = { ...pageModule('detail', ...patterns), urlQuery: query };
  const summary = { ...pageModule('summary', ...patterns), urlQuery: { ...query, tab: 'summary' } };
  const pages = new Map([['detail', detail], ['summary', summary]]);
  const route = (url: string, module?: string) => resolveByUrl(origin + url, { fixture: { lab: environment } },
    new Map([['fixture', pages]]), { module });
  const path = '/portal/#/requests/SyntheticObject?tab=detail';
  const ok = path + '&view=team-east';
  for (const url of [ok, path + '&view=team-%65ast&view=team-east',
    '/portal/?view=team-east#/requests/SyntheticObject?tab=detail',
    '/requests/SyntheticObject?tab=detail&view=team-east']) expect(route(url).module).toBe('detail');
  expect(route(ok.replace('tab=detail', 'tab=summary')).module).toBe('summary');
  for (const suffix of ['view=', 'view=team-summary', 'view=Team-east', 'view=team-east&view=team-west', 'view=team-east&tab=Detail']) {
    const url = '/portal/?view=team-east#/requests/SyntheticObject?tab=detail&' + suffix;
    for (const explicit of [undefined, 'detail']) expect(() => route(url, explicit)).toThrow(/参数 tab、view/);
  }
  expect(() => route('/requests/42?view=team-east')).toThrow(/参数 tab/);
  expect(matchesPageUrl(origin + '/requests/42?tab', patterns, { tab: '' })).toBe(true);
  expect(matchesPageUrl(origin + '/requests/42?tab=a+b', patterns, { tab: 'a b' })).toBe(true);
  pages.set('duplicate', detail);
  expect(() => route(ok)).toThrow(/detail、duplicate/);
  expect(route(ok, 'detail').module).toBe('detail');
  expect(() => route(ok, 'summary')).toThrow(/参数/);
});

test('A02 附着选路后同路径换记录阻止填写，通配标识不进探针、台账与续填', async ({ baseURL, playwright }, info) => {
  const { context, cdpUrl } = await launchBrowser(playwright, info);
  const { profileModule } = await import('../src/systems/demo/modules/profile/page.ts');
  const { probePage } = await import('../src/core/probe.ts');
  const { runScenario } = await import('../src/core/scenario.ts');
  const { actionCounts } = await import('./support/project.ts');
  const counts = actionCounts();
  const target = baseURL + '/profile/new#/requests/HiddenAlpha?tab=detail&ref=HiddenReference';
  const env = { ...environment, baseUrl: baseURL! };
  const page = context.pages()[0]!;
  await page.goto(target);
  const patterns = ['/profile/new#/requests/*'];
  const attach = { url: target, cdpUrl };
  try {
    await page.evaluate(() => { document.title = 'HiddenAlpha HiddenReference'; });
    const metadata = await probePage({ environment: env, attach, patterns });
    expect(metadata.urlPattern).toBe('/profile/new#/requests/*');
    expect(JSON.stringify(metadata)).not.toContain('Hidden');
    page.on('request', request => { if (request.method() === 'POST') counts.submit++; });
    const module: PageModule = {
      ...profileModule, urlPatterns: patterns, urlQuery: { tab: 'detail' },
      async assertReady(active) {
        await profileModule.assertReady(active);
        await active.evaluate(() => history.replaceState(null, '', location.href.replace('HiddenReference', 'ChangedPrivate')));
      },
      async fill(active) { counts.edit++; await active.getByTestId('note').fill('unsafe'); },
    };
    const report = await runScenario({
      system: 'fixture', environment: env, defaultEnv: 'lab', name: 'guard', mode: 'fill', attach,
      resolveEnvironment: () => env, getModule: () => module,
      async scenario(ctx) { return (await ctx.fill({ module: 'profile', caseId: 'PROFILE_001' })).exitCode; },
    });
    expect(report.exitCode).toBe(1);
    expect(report.steps[0]?.error).toMatch(/切换/);
    expect(JSON.stringify(report)).not.toMatch(/Hidden|ChangedPrivate/);
    expect(counts).toEqual(actionCounts());
    expect(page.isClosed()).toBe(false);
    await expect(page.getByTestId('note')).toHaveValue('Keep this note');
    const clean = target.split('?')[0]!;
    const recovery = recoveryProgress().describe({ mode: 'fill', module, environment: env, system: 'fixture',
      environmentName: 'lab', dataFile: 'sample.xlsx', caseId: 'A', attach: { cdpUrl, url: clean } },
      'A', { caseId: 'A', values: { note: 'hello' }, source: { file: 'sample.xlsx', sheet: 'data', row: 2 } });
    expect(recovery.command).toContain('--url-clip');
    expect(recovery.command).not.toContain('HiddenAlpha');
  } finally {
    await context.close();
  }
});
