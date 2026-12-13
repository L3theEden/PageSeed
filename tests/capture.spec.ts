import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';
import JSZip from 'jszip';
import { actionCounts } from './support/project.ts';
import type { PageModule } from '../src/core/module.ts';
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

  test('A03/A04 只读采值不取锁，遗漏位置保留行号，身份或会话变化不发布', async ({ baseURL }, info) => {
    const environment = { baseUrl: baseURL!, manualLogin: false, timeZone: 'UTC', loginDetection: { selector: '#sign-in' } };
    const url = baseURL + '/profile/new';
    const page = browser.pages()[0]!;
    await page.goto(url);
    const counts = actionCounts();
    page.on('framenavigated', () => counts.navigation++);
    page.on('filechooser', () => counts.upload++);
    page.on('request', req => { if (req.method() === 'POST') counts.submit++; });
    await page.exposeFunction('countEdit', () => counts.edit++);
    await page.evaluate(() => {
      const count = () => (window as unknown as { countEdit(): void }).countEdit();
      document.addEventListener('input', count);
      document.addEventListener('click', count);
    });
    const secret = 'SYNTHETIC-PRIVATE-TEXT';
    const hidden = { kind: 'text', sensitive: true } as const;
    let locked = false;
    let identity = 'same-role';
    const module: PageModule = {
      ...profileModule,
      schema: {
        moduleId: 'readonly', version: 1, fields: { contact: hidden, code: 'text' },
        items: { fields: { note: hidden, value: 'number' } },
        details: { members: { fields: { attachment: hidden, active: 'boolean' } } },
      },
      async assertReady(active, intent) {
        if (intent !== 'capture') await active.getByTestId('note').fill('edit');
        if (locked) throw new Error('需取锁才能读取');
        await profileModule.assertReady(active);
      },
      async readIdentity() { return identity; },
      async readValues() {
        counts.query++;
        return {
          contact: secret, code: '001',
          items: [{ line_no: 2, note: secret }, { line_no: 7, value: 0 }],
          details: { members: [{ line_no: 5, attachment: secret, active: false }, { line_no: 9, attachment: '' }] },
        };
      },
    };
    const options = { module, environment, attach: { cdpUrl: endpoint, url }, caseId: 'FIRST' };
    const out = info.outputPath('safe.xlsx');
    const written = await capture({ ...options, out });
    expect(written).toMatchObject({ items: 1, details: { members: 1 }, omittedSensitive: 3,
      omittedFields: ['data.contact', 'items[2].note', 'members[5].attachment'] });
    expect(JSON.stringify(written)).not.toContain(secret);
    const [row] = await loadWorkbook(out, module.schema);
    expect(row).toMatchObject({ values: { code: '001' }, items: [{ lineNo: 7, values: { value: 0 } }],
      details: { members: [{ lineNo: 5, values: { active: false } }] } });
    expect(JSON.stringify(row)).not.toContain(secret);
    const bytes = await readFile(out);
    const append = { ...options, append: out, caseId: 'NEXT' };
    locked = true;
    await expect(capture(append)).rejects.toThrow('取锁');
    expect(counts).toEqual({ ...actionCounts(), query: 1 });
    locked = false;
    await expect(capture({ ...append, module: { ...module, async assertReady() {
      identity = 'changed-while-waiting';
    } } })).rejects.toThrow('同一记录');
    expect(await readFile(out)).toEqual(bytes);
    expect(counts).toEqual({ ...actionCounts(), query: 1 });
    identity = 'same-role';
    await expect(capture({ ...append, module: { ...module, async readValues(active) {
      identity = 'other-role';
      return module.readValues!(active);
    } } })).rejects.toThrow('同一记录');
    expect(await readFile(out)).toEqual(bytes);
    await expect(capture({ ...append, module: { ...module, async readValues(active) {
      await active.evaluate(() => { document.body.append(Object.assign(document.createElement('div'),
        { id: 'sign-in', textContent: 'Sign in' })); });
      return module.readValues!(active);
    } } })).rejects.toThrow('登录状态');
    expect(await readFile(out)).toEqual(bytes);
    expect(counts).toEqual({ ...actionCounts(), query: 3 });
    expect(page.isClosed()).toBe(false);
    await info.attach('read-only', { contentType: 'application/json', body: JSON.stringify({ counts, omitted: written.omittedFields }) });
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
    await copyFile('data/demo/profile.xlsx', legacy);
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

  test('采集和原子追加具名明细，保留原有 items、特殊表名和非目标部件', async ({ baseURL }, info) => {
    const environment = { baseUrl: baseURL!, manualLogin: false, timeZone: 'Asia/Shanghai' };
    const url = `${baseURL}/profile/new`;
    const page = browser.pages()[0]!;
    await page.goto(url);
    await page.getByTestId('employee_code').fill('000061');
    const sensitive = 'fixture-private-detail-value';
    const module = {
      ...profileModule,
      schema: {
        ...profileModule.schema,
        items: { fields: { legacy_code: 'text' } },
        details: {
          members: { fields: { member_code: 'text', participating: 'boolean' } },
          'docs & refs': { fields: { doc_code: 'text', private_note: { kind: 'text', sensitive: true } } },
        },
      },
      async readValues(attached: Parameters<typeof profileModule.readValues>[0]) {
        return {
          ...await profileModule.readValues(attached),
          items: [{ line_no: 1, legacy_code: '000001' }],
          details: {
            members: [{ line_no: 1, member_code: '000002', participating: false }],
            'docs & refs': [{ line_no: 1, doc_code: '000003', private_note: sensitive }],
          },
        };
      },
    } as const;
    const options = { module, environment, attach: { cdpUrl: endpoint, url } };
    const file = info.outputPath('captured-details.xlsx');
    const counts = { items: 1, details: { members: 1, 'docs & refs': 1 }, omittedSensitive: 1 };
    expect(await capture({ ...options, caseId: 'FIRST', out: file })).toMatchObject(counts);

    const starting = await JSZip.loadAsync(await readFile(file));
    starting.file('customXml/item1.xml', '<fixtureExtension version="1" />');
    await writeFile(file, await starting.generateAsync({ type: 'nodebuffer' }));
    expect(await capture({ ...options, caseId: 'SECOND', append: file })).toMatchObject(counts);
    const [first, second] = await loadWorkbook(file, module.schema);
    expect([first?.caseId, second?.caseId]).toEqual(['FIRST', 'SECOND']);
    for (const row of [first, second]) {
      expect(row).toMatchObject({
        values: { employee_code: '000061' }, items: [{ lineNo: 1, values: { legacy_code: '000001' } }],
        details: {
          members: [{ lineNo: 1, values: { member_code: '000002', participating: false } }],
          'docs & refs': [{ lineNo: 1, values: { doc_code: '000003' } }],
        },
      });
      expect(row?.details?.['docs & refs'][0]?.values).not.toHaveProperty('private_note');
    }
    const finished = await JSZip.loadAsync(await readFile(file));
    for (const path of Object.keys(starting.files).filter(path => !starting.files[path]!.dir)) {
      const xml = await finished.file(path)?.async('string');
      expect(xml).not.toContain(sensitive);
      if (!/^xl\/worksheets\/sheet[2-5]\.xml$/.test(path)) expect(xml).toBe(await starting.file(path)?.async('string'));
    }

    const lastDetail = 'xl/worksheets/sheet5.xml';
    const detailXml = await finished.file(lastDetail)!.async('string');
    finished.file(lastDetail, detailXml.replace('</worksheet>', '<tableParts count="0"/></worksheet>'));
    const before = await finished.generateAsync({ type: 'nodebuffer' });
    await writeFile(file, before);
    expect(await checkTemplate(file, module.schema)).toMatchObject({ compatible: true });
    await expect(capture({ ...options, caseId: 'ROLLBACK', append: file })).rejects.toThrow('docs & refs 使用未支持的工作表结构');
    expect(await readFile(file)).toEqual(before);

    const invalid = info.outputPath('duplicate-detail.xlsx');
    await expect(capture({ ...options, caseId: 'INVALID', out: invalid, module: {
      ...module,
      async readValues(attached) {
        const values = await module.readValues(attached);
        return { ...values, details: { members: [...values.details.members, ...values.details.members] } };
      },
    } })).rejects.toThrow('members 页面明细行缺少唯一的正整数 line_no');
    await expect(stat(invalid)).rejects.toMatchObject({ code: 'ENOENT' });

    const unreadable = info.outputPath('unreadable-detail.xlsx');
    const failure = capture({ ...options, caseId: 'PRIVATE', out: unreadable, module: {
      ...module,
      async readValues() { throw new Error(sensitive); },
    } });
    await expect(failure).rejects.toThrow('无法读取当前页面字段');
    await expect(failure).rejects.not.toHaveProperty('cause');
    await expect(stat(unreadable)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(page.getByTestId('employee_code')).toHaveValue('000061');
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
      const loaded = await invoke('validate', '--system', 'demo', '--config', config, '--module', 'profile', '--data', out, '--case', 'CLI_CAPTURE', '--json');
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
    await copyFile('data/demo/profile.xlsx', append);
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

    await page.goto(url);
    let readAfterNavigation = false;
    await expect(capture({ ...options, out, module: {
      ...profileModule,
      async assertReady(attached) {
        await profileModule.assertReady(attached);
        await attached.goto(`${baseURL}/order/new`);
      },
      async readValues() {
        readAfterNavigation = true;
        return {};
      },
    } })).rejects.toThrow('目标标签页在采集中已切换');
    expect(readAfterNavigation).toBe(false);
    await expect(stat(out)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

test('last 只保留可复跑的路由元数据，文件权限为 0600', async ({}, info) => {
  const filename = info.outputPath('context', '.last-run.json');
  await mkdir(info.outputPath('context'), { recursive: true });
  const context = {
    mode: 'fill', system: 'demo', env: 'local', module: 'profile', dataFile: 'data/demo/profile.xlsx', caseId: 'CASE_1',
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
