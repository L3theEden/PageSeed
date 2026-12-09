import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';
import JSZip from 'jszip';
import { capture } from '../src/core/capture.ts';
import { readLastRun, writeLastRun } from '../src/core/last-run.ts';
import { checkTemplate, initTemplate } from '../src/core/template.ts';
import { loadWorkbook, readWorkbookFile } from '../src/core/workbook.ts';
import { orderModule } from '../src/systems/demo/modules/order/page.ts';
import { profileModule } from '../src/systems/demo/modules/profile/page.ts';

test.describe('采集现有浏览器表单', () => {
  let profile: string;
  let browser: BrowserContext;
  let endpoint: string;

  test.beforeEach(async ({ playwright }) => {
    profile = await mkdtemp(join(tmpdir(), 'pageseed-capture-'));
    browser = await playwright.chromium.launchPersistentContext(profile, { args: ['--remote-debugging-port=0'] });
    const port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
    endpoint = `http://127.0.0.1:${port}`;
  });

  test.afterEach(async () => {
    await browser?.close();
    await rm(profile, { recursive: true, force: true });
  });

  test('新工作簿保留前导零、日期、零和 FALSE，采集不修改页面', async ({ baseURL }, info) => {
    const environment = { baseUrl: baseURL!, manualLogin: false, timeZone: 'Asia/Shanghai' };
    const url = `${baseURL}/profile/new`;
    const page = browser.pages()[0]!;
    await page.goto(url);
    const expected = {
      employee_code: '000057', display_name: '手填档案', start_date: '2026-01-29', allowance: 0, active: false, note: '\\__CLEAR__',
    };
    await profileModule.fill(page, {
      caseId: 'MANUAL', source: { file: '', sheet: 'data', row: 0 }, values: expected,
    }, () => {});
    let submissions = 0;
    page.on('request', request => { if (request.method() === 'POST') submissions++; });
    const options = { module: profileModule, environment, attach: { cdpUrl: endpoint, url }, caseId: 'MANUAL', caseName: '春节前建档' };
    const out = info.outputPath('new.xlsx');
    const written = await capture({ ...options, out });
    expect(written).toEqual({ path: out, caseId: 'MANUAL', items: 0, omittedSensitive: 0 });
    expect((await stat(out)).mode & 0o777).toBe(0o600);
    const [record] = await loadWorkbook(out, profileModule.schema);
    expect(record).toMatchObject({ caseId: 'MANUAL', caseName: '春节前建档', values: expected });
    const { workbook } = await readWorkbookFile(out);
    const data = workbook.getWorksheet('data')!;
    const headings = data.getRow(1).values as string[];
    expect(data.getCell(2, headings.indexOf('employee_code')).numFmt).toBe('@');
    expect(data.getCell(2, headings.indexOf('start_date')).value).toEqual(new Date('2026-01-29T00:00:00.000Z'));
    expect(await profileModule.readValues(page)).toEqual(expected);
    expect(page.url()).toBe(url);
    expect(submissions).toBe(0);
    await page.getByTestId('display_name').fill('改过再回填');
    await profileModule.fill(page, record!, () => {});
    expect(await profileModule.readValues(page)).toEqual(expected);
    const original = await readFile(out);
    await expect(capture({ ...options, out })).rejects.toThrow('目标文件已存在');
    expect(await readFile(out)).toEqual(original);

    const legacy = info.outputPath('without-case-name.xlsx');
    await copyFile('data/profile.xlsx', legacy);
    await capture({ ...options, append: legacy });
    expect((await loadWorkbook(legacy, profileModule.schema)).at(-1))
      .toMatchObject({ caseId: 'MANUAL', caseName: '春节前建档', values: expected });
  });

  test('追加订单明细保留原样式、数据和扩展部件，排除敏感字段并拒绝禁用用例同名', async ({ baseURL }, info) => {
    const environment = { baseUrl: baseURL!, manualLogin: false, timeZone: 'Asia/Shanghai' };
    const url = `${baseURL}/order/new`;
    const page = browser.pages()[0]!;
    await page.goto(url);
    const source = { file: '', sheet: 'data', row: 0 };
    const sensitive = 'fixture-private-instructions';
    await orderModule.fill(page, {
      caseId: 'MANUAL', source,
      values: { request_code: '00042', needed_on: '2026-09-01', priority: 'URGENT', instructions: sensitive },
      items: [
        { lineNo: 1, source, values: { sku: '000800', quantity: 0 } },
        { lineNo: 4, source, values: { sku: '000900', quantity: 5 } },
      ],
    }, () => {});
    const append = info.outputPath('styled-append.xlsx');
    await initTemplate(append, orderModule.schema, { rows: [
      { case_id: 'EXISTING', request_code: '00001', priority: 'NORMAL', needed_on: new Date('2026-03-01T00:00:00Z') },
      { case_id: 'DISABLED', enabled: false, request_code: '只保留草稿' },
    ] });
    const { workbook } = await readWorkbookFile(append);
    workbook.getWorksheet('data')!.getCell('A2').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFAA' } };
    await workbook.xlsx.writeFile(append);
    const packageWithExtraPart = await JSZip.loadAsync(await readFile(append));
    packageWithExtraPart.file('customXml/item1.xml', '<fixtureExtension version="1" />');
    await writeFile(append, await packageWithExtraPart.generateAsync({ type: 'nodebuffer' }));
    const original = await readFile(append);
    const options = { module: orderModule, environment, attach: { cdpUrl: endpoint, url }, append };
    await expect(capture({ ...options, caseId: 'DISABLED' })).rejects.toThrow('case_id 已存在');
    expect(await readFile(append)).toEqual(original);

    expect(await capture({ ...options, caseId: 'MANUAL_ORDER', caseName: '现场录入' })).toMatchObject({ items: 2, omittedSensitive: 1 });
    expect(await checkTemplate(append, orderModule.schema)).toMatchObject({ compatible: true });
    const originalZip = await JSZip.loadAsync(original);
    const resultZip = await JSZip.loadAsync(await readFile(append));
    for (const part of Object.keys(originalZip.files).filter(part => !originalZip.files[part]!.dir)) {
      if (['xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml'].includes(part)) continue;
      expect(await resultZip.file(part)?.async('string')).toEqual(await originalZip.file(part)!.async('string'));
    }
    const saved = await loadWorkbook(append, orderModule.schema);
    expect(saved.map(row => row.caseId)).toEqual(['EXISTING', 'MANUAL_ORDER']);
    expect(saved[0]?.values.request_code).toBe('00001');
    expect(saved[1]).toMatchObject({ caseName: '现场录入', values: { request_code: '00042', needed_on: '2026-09-01', priority: 'URGENT' } });
    expect(saved[1]!.values).not.toHaveProperty('instructions');
    expect(saved[1]!.items?.map(({ lineNo, values }) => [lineNo, values])).toEqual([
      [1, { sku: '000800', quantity: 0 }], [4, { sku: '000900', quantity: 5 }],
    ]);
    const reread = await readWorkbookFile(append);
    expect(reread.workbook.getWorksheet('data')!.getCell('A2').fill)
      .toEqual(workbook.getWorksheet('data')!.getCell('A2').fill);
    expect(await page.getByTestId('instructions').inputValue()).toBe(sensitive);
    await expect(page.getByTestId('line-4')).toBeVisible();
  });

  test('CLI 按网址采值再校验和填写，last 不重放临时覆写', async ({ baseURL }) => {
    const page = browser.pages()[0]!;
    const url = `${baseURL}/profile/new`;
    await page.goto(url);
    await page.getByTestId('employee_code').fill('000567');
    await page.getByTestId('note').fill('来自手填');
    const cwd = await mkdtemp(join(tmpdir(), 'pageseed-capture-cli-'));
    const cli = resolve('src/cli.ts');
    const run = promisify(execFile);
    try {
      const config = join(cwd, 'config.local.json');
      const out = join(cwd, 'captured.xlsx');
      await writeFile(config, JSON.stringify({ demo: { local: {
        baseUrl: baseURL, timeZone: 'Asia/Shanghai', manualLogin: false, cdpUrl: endpoint,
      } } }));
      const invoke = (...args: string[]) => run(process.execPath, [cli, ...args], { cwd, timeout: 12000 });
      await invoke('capture', '--config', config, '--url', url, '--case', 'CLI_CAPTURE', '--case-name', '手工录入', '--out', out);
      const loaded = await invoke('validate', '--config', config, '--module', 'profile', '--data', out, '--case', 'CLI_CAPTURE', '--json');
      expect(JSON.parse(loaded.stdout.trim())).toMatchObject({ exitCode: 0 });
      await invoke('fill', '--config', config, '--url', url, '--data', out, '--case', 'CLI_CAPTURE', '--set', 'note=临时覆盖');
      await expect(page.getByTestId('note')).toHaveValue('临时覆盖');
      const state = join(cwd, 'output', '.last-run.json');
      expect(await readFile(state, 'utf8')).not.toContain('临时覆盖');
      await invoke('last', '--case', 'CLI_CAPTURE', '--dry-run', '--json');
      await expect(page.getByTestId('note')).toHaveValue('临时覆盖');
      await invoke('last', '--case', 'CLI_CAPTURE');
      await expect(page.getByTestId('note')).toHaveValue('来自手填');
      await expect(page.getByTestId('employee_code')).toHaveValue('000567');
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test('追加锁避免并发覆盖，采集期间切换表单时不生成工作簿', async ({ baseURL }, info) => {
    const environment = { baseUrl: baseURL!, manualLogin: false, timeZone: 'Asia/Shanghai' };
    const url = `${baseURL}/profile/new`;
    const page = browser.pages()[0]!;
    await page.goto(url);
    const append = info.outputPath('locked.xlsx');
    await copyFile('data/profile.xlsx', append);
    const original = await readFile(append);
    const lock = `${append}.pageseed-capture.lock`;
    await writeFile(lock, '由另一个操作持有', { flag: 'wx', mode: 0o600 });
    const options = { module: profileModule, environment, attach: { cdpUrl: endpoint, url }, caseId: 'RACE' };
    await expect(capture({ ...options, append })).rejects.toThrow('工作簿已有追加锁');
    expect(await readFile(lock, 'utf8')).toBe('由另一个操作持有');
    expect(await readFile(append)).toEqual(original);

    const out = info.outputPath('navigated.xlsx');
    await expect(capture({ ...options, out, module: {
      ...profileModule,
      async readValues(attached) {
        const values = await profileModule.readValues(attached);
        await attached.goto(`${baseURL}/order/new`);
        return values;
      },
    } })).rejects.toThrow('目标标签页在采集中已切换');
    await expect(stat(out)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(page.getByRole('heading', { name: 'New order' })).toBeVisible();
  });
});

test('last 只保留可复跑的路由元数据，文件权限为 0600', async ({}, info) => {
  const filename = info.outputPath('context', '.last-run.json');
  await mkdir(info.outputPath('context'), { recursive: true });
  const context = {
    mode: 'fill', system: 'demo', env: 'local', module: 'profile', dataFile: 'data/profile.xlsx', caseId: 'CASE_1',
    url: 'http://127.0.0.1:4173/profile/new', cdpUrl: 'http://127.0.0.1:9222', incognito: true,
    overrides: { note: '测试专用临时说明' },
  } as const;
  expect(await writeLastRun(context, filename)).toBe(true);
  expect((await stat(filename)).mode & 0o777).toBe(0o600);
  const raw = await readFile(filename, 'utf8');
  expect(raw).not.toContain('测试专用临时说明');
  expect(await readLastRun(filename)).toEqual({ ...context, overrides: undefined });
  expect(await writeLastRun({ ...context, url: `${context.url}?session=fixture` }, filename)).toBe(false);
  await expect(readLastRun(filename)).rejects.toThrow('没有可复跑的记录');
  expect(await writeLastRun({ ...context, cdpUrl: 'ws://127.0.0.1:9222/devtools/browser/fixture' }, filename)).toBe(false);
});
