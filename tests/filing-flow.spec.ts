import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Browser, TestInfo } from '@playwright/test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import type { ScenarioReport } from '../src/core/scenario.ts';
import { startMockDemo } from './support/mock-demo.ts';

const execute = promisify(execFile);
const executable = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const dataDir = fileURLToPath(new URL('../data/demo/', import.meta.url));
const playwrightModule = new URL('../node_modules/@playwright/test/index.mjs', import.meta.url).href;

async function workspace(info: TestInfo, editableAdmin = false) {
  const cwd = info.outputPath('workspace');
  await mkdir(join(cwd, 'data'), { recursive: true });
  const data = join(cwd, 'data', 'demo');
  if (!editableAdmin) {
    await symlink(dataDir, data, 'dir');
  } else {
    await mkdir(data);
    const entries = await readdir(dataDir, { withFileTypes: true });
    await Promise.all(entries.map(entry => {
      const source = join(dataDir, entry.name);
      const target = join(data, entry.name);
      return entry.name === 'filing-admin.xlsx' ? copyFile(source, target) : symlink(source, target, entry.isDirectory() ? 'dir' : 'file');
    }));
  }
  return cwd;
}

async function nodeCli(cwd: string, args: readonly string[], importHook?: string) {
  const setup = importHook ? ['--import', pathToFileURL(importHook).href] : [];
  const run = execute(process.execPath, [...setup, executable, ...args], { cwd, timeout: 25_000 });
  run.child.stdin?.end();
  try {
    return { code: 0, ...await run };
  } catch (error) {
    const failed = error as { code?: number; killed?: boolean; stdout: string; stderr: string };
    if (failed.killed || typeof failed.code !== 'number') throw error;
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

async function environmentFile(cwd: string, baseUrl: string) {
  const config = join(cwd, 'settings.json');
  await writeFile(config, JSON.stringify({ demo: { local: { baseUrl, timeZone: 'Asia/Shanghai' } } }));
  return config;
}

function scenarioArgs(mode: 'fill' | 'seed', config: string, ...args: string[]) {
  return [mode, '--system', 'demo', '--scenario', 'filing-flow', '--config', config, '--json', ...args];
}

function reportResult(run: Awaited<ReturnType<typeof nodeCli>>) {
  expect(run.code, `${run.stdout}\n${run.stderr}`).toBe(0);
  const report = JSON.parse(run.stdout) as ScenarioReport;
  expect(report).toMatchObject({ scenario: 'filing-flow', scenarioRunId: expect.any(String), exitCode: 0 });
  expect(report.steps.map(step => step.scenario)).toEqual(report.steps.map((_, index) => ({
    name: 'filing-flow', runId: report.scenarioRunId, stepIndex: index + 1,
  })));
  return report;
}

function createdId(report: ScenarioReport) {
  const create = report.steps[0]?.outcome;
  if (create?.status !== 'created') throw new Error('缺少主单创建回执');
  expect(create.businessId).toMatch(/^FLG-\d+$/);
  return create.businessId;
}

async function readFiling(request: APIRequestContext, baseURL: string, id: string) {
  const response = await request.get(`${baseURL}/api/filings/${id}`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function postObserver(cwd: string) {
  const hook = join(cwd, 'observe-posts.mjs');
  const log = join(cwd, 'posts.txt');
  await writeFile(log, '');
  await writeFile(hook, `
    import { appendFileSync } from 'node:fs';
    import { chromium } from ${JSON.stringify(playwrightModule)};
    const launch = chromium.launch.bind(chromium);
    chromium.launch = async options => {
      const browser = await launch(options);
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async options => {
        const context = await newContext(options);
        context.on('request', request => {
          if (request.method() === 'POST') appendFileSync(${JSON.stringify(log)}, new URL(request.url()).pathname + '\\n');
        });
        return context;
      };
      return browser;
    };
  `);
  return { hook, log, read: async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean) };
}

test('申报场景离线校验主单并保存关联台账，动态分支等待真实 ID', async ({}, info) => {
  const cwd = await workspace(info);
  const config = await environmentFile(cwd, 'http://127.0.0.1:1');
  const run = await nodeCli(cwd, scenarioArgs('seed', config, '--dry-run', '--record', '--case', 'FILING_CREATE_001',
    '--param', 'sections=a,b', '--set', 'title=仅验证母版'));
  const report = reportResult(run);
  expect(run.stderr).not.toMatch(/browser\.(launch|attach|login)/);
  expect(report.steps).toHaveLength(1);
  const [step] = report.steps;
  expect(step).toMatchObject({ module: 'filing-create', status: 'planned', requestedCase: 'FILING_CREATE_001',
    data: { values: { title: '仅验证母版' } },
  });
  expect(step?.outcome).toBeUndefined();
  expect(JSON.parse(await readFile(join(cwd, 'output/runs', step!.runId, 'run.json'), 'utf8'))).toEqual(step);
});

test('真实主单 ID 串起仅 A 与 A+B 的场景分支并读回工作簿明细', async ({ baseURL, request }, info) => {
  test.setTimeout(45_000);
  const cwd = await workspace(info, true);
  const config = await environmentFile(cwd, baseURL!);
  const firstRun = await nodeCli(cwd, scenarioArgs('seed', config, '--param', 'sections=a', '--set', 'title=仅申报 A'));
  const first = reportResult(firstRun);
  const firstId = createdId(first);
  expect(first.steps.map(step => [step.module, step.status])).toEqual([
    ['filing-create', 'created'], ['filing-admin', 'created'], ['filing-section-a', 'created'],
  ]);
  const a = await readFiling(request, baseURL!, firstId);
  expect(a).toMatchObject({ id: firstId, title: '仅申报 A', enabledSections: ['a'] });
  expect(a.sectionA).toBeTruthy();
  expect(a.sectionB).toBeNull();

  const secondRun = await nodeCli(cwd, scenarioArgs('seed', config, '--param', 'sections=a,b', '--set', 'title=完整申报'));
  const both = reportResult(secondRun);
  const bothId = createdId(both);
  expect(bothId).not.toBe(firstId);
  expect(both.steps.map(step => [step.module, step.status])).toEqual([
    ['filing-create', 'created'], ['filing-admin', 'created'], ['filing-section-a', 'created'], ['filing-section-b', 'created'],
  ]);
  expect(both.steps.map(step => step.outcome)).toEqual(both.steps.map(() =>
    expect.objectContaining({ status: 'created', businessId: bothId })));
  const ab = await readFiling(request, baseURL!, bothId);
  expect(ab).toMatchObject({ id: bothId, title: '完整申报', enabledSections: ['a', 'b'] });
  expect(ab.sectionA).toMatchObject({
    status: 'SAVED', has_external_party: 'YES', effective_date: '2026-12-21',
    summary_notes: expect.stringMatching(/\S/), supporting_doc: 'filing-example.txt',
    members: [expect.objectContaining({ line_no: 1, member_code: '00007' })],
    attachments: [expect.objectContaining({ line_no: 1, sensitive_note: 'fixture-filing-private-note' })],
  });
  expect(ab.sectionB).toMatchObject({ show_notes: 'YES', secondary_notes: expect.stringMatching(/\S/) });
  const detailsReport = both.steps[2]!;
  const journal = await readFile(join(cwd, 'output/runs', detailsReport.runId, 'run.json'), 'utf8');
  const output = secondRun.stdout + secondRun.stderr + journal;
  expect(output).not.toContain('fixture-filing-private-note');
  expect(output).toContain('[已脱敏]');
  expect(detailsReport.evidence).toEqual([]);
  const bundle = await nodeCli(cwd, ['export-bundle', detailsReport.runId]);
  expect(bundle.code, bundle.stderr).toBe(0);
  const archive = await JSZip.loadAsync(await readFile(resolve(cwd, JSON.parse(bundle.stdout).path)));
  const exportedJournal = await archive.file('run.json')!.async('string');
  expect(JSON.parse(exportedJournal)).toEqual(JSON.parse(journal));
  expect(exportedJournal).not.toContain('fixture-filing-private-note');
  expect(typeof ab.correlation_ref).toBe('string');
  const correlated = await request.get(`${baseURL}/api/filings`, { params: { correlation_ref: ab.correlation_ref } });
  expect(correlated.status()).toBe(200);
  expect(await correlated.json()).toMatchObject({ records: [expect.objectContaining({ id: bothId })] });

  const file = join(cwd, 'data', 'demo', 'filing-admin.xlsx');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  const sheet = workbook.getWorksheet('data')!;
  const headers = sheet.getRow(1).values as ExcelJS.CellValue[];
  const caseIdColumn = headers.indexOf('case_id');
  const sectionBColumn = headers.indexOf('section_b');
  const cases = sheet.getColumn(caseIdColumn).values as ExcelJS.CellValue[];
  const row = cases.indexOf('FILING_ADMIN_BOTH');
  expect(row).toBeGreaterThan(1);
  expect(sheet.getCell(row, sectionBColumn).value).toBe(true);
  sheet.getCell(row, sectionBColumn).value = false;
  await workbook.xlsx.writeFile(file);

  const readbackBranch = reportResult(await nodeCli(cwd, scenarioArgs('seed', config, '--param', 'sections=a,b')));
  expect(readbackBranch.steps.map(step => step.module)).toEqual(['filing-create', 'filing-admin', 'filing-section-a']);
  const readbackId = createdId(readbackBranch);
  expect(await readFiling(request, baseURL!, readbackId)).toMatchObject({ id: readbackId, enabledSections: ['a'], sectionB: null });
});

test('末步只填与已建主单全章只填保留未提交状态', async ({ baseURL, request }, info) => {
  const cwd = await workspace(info);
  const config = await environmentFile(cwd, baseURL!);
  const observed = await postObserver(cwd);
  const last = reportResult(await nodeCli(cwd, scenarioArgs('seed', config, '--param', 'sections=a,b', '--param', 'mode=fill-last'), observed.hook));
  const id = createdId(last);
  expect(last.steps.map(step => [step.module, step.status])).toEqual([
    ['filing-create', 'created'], ['filing-admin', 'created'], ['filing-section-a', 'created'], ['filing-section-b', 'filled'],
  ]);
  const posts = await observed.read();
  expect(posts).toEqual(['/filing', `/filing/${id}/admin`, `/filing/${id}/section/a`]);
  const saved = await readFiling(request, baseURL!, id);
  expect(saved).toMatchObject({ id, enabledSections: ['a', 'b'] });
  expect(saved.sectionA).toBeTruthy();
  expect(saved.sectionB).toBeNull();

  await writeFile(observed.log, '');
  const completed = reportResult(await nodeCli(cwd, scenarioArgs('fill', config, '--param', `filing_id=${id}`,
    '--param', 'sections=a,b', '--no-highlight'), observed.hook));
  expect(completed.steps.map(step => [step.module, step.status])).toEqual([
    ['filing-admin', 'filled'], ['filing-section-a', 'filled'], ['filing-section-b', 'filled'],
  ]);
  expect(await observed.read()).toEqual([]);
  expect(await readFiling(request, baseURL!, id)).toEqual(saved);
});

test('真实 A 章探针识别动态题，附着补填保留手填，采值追加两张明细且跳过敏感格', async ({ baseURL, request, playwright }, info) => {
  test.setTimeout(45_000);
  const cwd = await workspace(info);
  const config = await environmentFile(cwd, baseURL!);
  const setup = reportResult(await nodeCli(cwd, scenarioArgs('seed', config, '--param', 'sections=a', '--param', 'mode=fill-last')));
  const id = createdId(setup);
  const url = `${baseURL}/filing/${id}/section/a`;
  const starting = await readFiling(request, baseURL!, id);
  expect(starting.sectionA).toBeNull();
  const profile = join(cwd, 'cdp-profile');
  await mkdir(profile);
  const context = await playwright.chromium.launchPersistentContext(profile, { args: ['--remote-debugging-port=0'] });
  try {
    const [cdpPort] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
    const attached = ['--system', 'demo', '--config', config, '--url', url, '--cdp', `http://127.0.0.1:${cdpPort}`];
    const [page] = context.pages();
    await page!.goto(url);
    const posts: string[] = [];
    page!.on('request', request => { if (request.method() === 'POST') posts.push(request.url()); });
    const snapshot = join(cwd, 'before.json');
    const probe = await nodeCli(cwd, ['probe', ...attached, '--save', snapshot, '--json']);
    expect(probe.code, probe.stderr).toBe(0);
    expect(JSON.parse(probe.stdout).controls).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ testId: 'external_party_name' }),
    ]));
    const fill = (...args: string[]) => nodeCli(cwd, ['fill', ...attached, '--module', 'filing-section-a',
      '--case', 'FILING_SECTION_A_001', '--no-highlight', '--json', ...args]);
    const first = await fill();
    expect(first.code, first.stderr).toBe(0);
    await expect(page!.getByTestId('external_party_name')).toBeVisible();
    await expect(page!.getByTestId('calendar-display')).toHaveText('2026-12-21');
    await expect(page!.getByTestId('supporting-doc-name')).toHaveText('filing-example.txt');
    const changed = await nodeCli(cwd, ['probe', ...attached, '--diff', snapshot, '--json']);
    expect(changed.code, changed.stderr).toBe(0);
    expect(JSON.parse(changed.stdout).diff.added).toEqual(expect.arrayContaining([
      expect.objectContaining({ testId: 'external_party_name' }),
      expect.objectContaining({ testId: 'summary_notes' }),
    ]));
    expect(changed.stdout).not.toContain('fixture-filing-private-note');

    const member = page!.getByTestId('members-line-1');
    const code = member.getByTestId('member_code');
    const name = member.getByTestId('member_name');
    const originalName = await name.inputValue();
    await expect(code).toHaveValue('00007');
    await code.fill('00999');
    await name.clear();
    const protectedFill = await fill('--only-empty');
    expect(protectedFill.code, protectedFill.stderr).toBe(0);
    await expect(code).toHaveValue('00999');
    await expect(name).toHaveValue(originalName);

    const workbookFile = join(cwd, 'captured.xlsx');
    const capture = (caseId: string, destination: '--out' | '--append') => nodeCli(cwd, ['capture', ...attached,
      '--module', 'filing-section-a', '--case', caseId, destination, workbookFile]);
    const captured = await capture('PAGE_CAPTURE_001', '--out');
    expect(captured.code, captured.stderr).toBe(0);
    const captureResult = JSON.parse(captured.stdout);
    expect(captureResult).toMatchObject({ details: { members: 1, attachments: 1 } });
    expect(captureResult.omittedSensitive).toBeGreaterThan(0);
    await code.fill('00888');
    const appended = await capture('PAGE_CAPTURE_002', '--append');
    expect(appended.code, appended.stderr).toBe(0);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(workbookFile);
    function column(sheetName: string, key: string) {
      const sheet = workbook.getWorksheet(sheetName)!;
      const headers = sheet.getRow(1).values as ExcelJS.CellValue[];
      const column = headers.indexOf(key);
      expect(column).toBeGreaterThan(0);
      return [2, 3].map(row => sheet.getCell(row, column).value);
    }
    expect(column('members', 'member_code')).toEqual(['00999', '00888']);
    expect(column('attachments', 'case_id')).toEqual(['PAGE_CAPTURE_001', 'PAGE_CAPTURE_002']);
    expect(column('attachments', 'sensitive_note')).toEqual([null, null]);
    expect(captured.stdout + appended.stdout).not.toContain('fixture-filing-private-note');
    expect(posts).toEqual([]);
    expect(await readFiling(request, baseURL!, id)).toEqual(starting);
  } finally {
    await context.close();
  }
});

async function signIn(browser: Browser, baseURL: string, role: string, storageState: string) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`${baseURL}/login`);
    await page.getByTestId('demo-role').selectOption(role);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Demo forms', exact: true })).toBeVisible();
    const state = await context.storageState({ path: storageState });
    return state.cookies.find(cookie => cookie.name === 'pageseed_demo_auth')?.value;
  } finally {
    await context.close();
  }
}

test('真实演示角色会话隔离，同角色复用而跨角色保存按服务端身份读回', async ({ browser, playwright }, info) => {
  const service = await startMockDemo();
  try {
    const cwd = await workspace(info);
    const config = join(cwd, 'roles.json');
    const environments = new Map<string, object>();
    const tokens = new Set<string>();
    for (const role of ['admin', 'dept-a', 'dept-b']) {
      const storageState = join(cwd, `${role}.json`);
      const token = await signIn(browser, service.baseUrl, role, storageState);
      if (!token) throw new Error('登录未生成会话');
      tokens.add(token);
      environments.set(role, {
        baseUrl: service.baseUrl, timeZone: 'Asia/Shanghai', storageState, role,
        loginDetection: { urlPrefix: '/login' },
      });
    }
    expect(tokens.size).toBe(3);
    await writeFile(config, JSON.stringify({ demo: Object.fromEntries(environments) }));
    const flags = ['--env', 'admin', '--param', 'admin-env=admin', '--param', 'section-a-env=dept-a', '--param', 'section-b-env=dept-b'];
    const run = await nodeCli(cwd, scenarioArgs('seed', config, ...flags, '--param', 'sections=a,b'));
    const report = reportResult(run);
    const id = createdId(report);
    expect(report.steps.map(step => step.environment)).toEqual(['admin', 'admin', 'dept-a', 'dept-b']);
    const steps = report.steps.flatMap(step => step.steps.map(entry => entry.step));
    expect(steps.filter(step => step === 'browser.launch')).toHaveLength(1);
    expect(steps.filter(step => step === 'browser.reuse')).toHaveLength(1);
    for (const token of tokens) expect(run.stdout + run.stderr).not.toContain(token);
    const authorized = await playwright.request.newContext({ storageState: join(cwd, 'admin.json') });
    const wrong = await playwright.request.newContext({ storageState: join(cwd, 'dept-b.json') });
    try {
      const filing = await readFiling(authorized, service.baseUrl, id);
      expect(filing).toMatchObject({ id, enabledSections: ['a', 'b'],
        admin: { role: 'admin' }, sectionA: { role: 'dept-a' }, sectionB: { role: 'dept-b' },
      });
      const denied = await wrong.get(`${service.baseUrl}/filing/${id}/admin`);
      expect(denied.status()).toBe(403);
    } finally {
      await Promise.all([authorized.dispose(), wrong.dispose()]);
    }
  } finally {
    await service.stop();
  }
});
