import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { connectAttachedPage, parseCdpEndpoint, probeCdpEndpoint } from '../src/core/attach.ts';
import { selectFill } from '../src/core/fill-selection.ts';
import type { RunReport } from '../src/core/run.ts';
import { loadWorkbook, selectCase } from '../src/core/workbook.ts';
import { orderModule } from '../src/systems/demo/modules/order/page.ts';

async function runFill(
  cwd: string,
  options: { cdpUrl: string; url: string; module: string; caseId: string; extra?: string[]; interruptAt?: string },
) {
  const cli = resolve('src/cli.ts');
  const data = resolve('data', 'demo', `${options.module}.xlsx`);
  await mkdir(cwd, { recursive: true });
  const config = join(cwd, 'config.json');
  await writeFile(config, JSON.stringify({
    demo: { local: { baseUrl: new URL(options.url).origin, manualLogin: false, timeZone: 'Asia/Shanghai' } },
  }));
  const args = [
    cli, 'fill', '--config', config, '--module', options.module, '--data', data, '--case', options.caseId,
    '--url', options.url, '--cdp', options.cdpUrl, ...(options.extra ?? []),
  ];
  const result = await new Promise<{ code: number | null; signal: string | null; output: string }>((complete, reject) => {
    const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGTERM'), 12_000);
    let output = '';
    let interrupted = false;
    function collect(chunk: string) {
      output += chunk;
      if (options.interruptAt && !interrupted && output.includes(options.interruptAt)) {
        interrupted = true;
        child.kill('SIGINT');
      }
    }
    child.stdout.setEncoding('utf8').on('data', collect);
    child.stderr.setEncoding('utf8').on('data', collect);
    child.once('error', reject);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      complete({ code, signal, output });
    });
  });
  const journal = /运行记录 ([^\r\n]+)/.exec(result.output)?.[1];
  const journalFile = journal ? join(cwd, journal) : undefined;
  return {
    ...result,
    evidence: journalFile ? await readdir(dirname(journalFile)) : [],
    run: journalFile ? JSON.parse(await readFile(journalFile, 'utf8')) as RunReport : undefined,
  };
}

test.describe('已有 CDP 浏览器的标签页选择', () => {
  let profile: string;
  let persistent: BrowserContext | undefined;
  let owner: Browser | undefined;
  let cdpUrl: string;

  test.beforeEach(async ({ playwright }) => {
    profile = await mkdtemp(join(tmpdir(), 'pageseed-attach-test-'));
    persistent = await playwright.chromium.launchPersistentContext(profile, {
      args: ['--remote-debugging-port=0'],
    });
    const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
    cdpUrl = `http://127.0.0.1:${port}`;
    owner = await playwright.chromium.connectOverCDP(cdpUrl, { noDefaults: true });
  });

  test.afterEach(async () => {
    await owner?.close();
    await persistent?.close();
    await rm(profile, { recursive: true, force: true });
    owner = undefined;
    persistent = undefined;
  });

  async function enter(page: Page, url: string, note: string) {
    await page.goto(url);
    await page.getByTestId('note').fill(note);
  }

  test('普通和隐私标签页同址时拒绝猜测，并在筛选后保留两个原页', async ({ baseURL }) => {
    const url = `${baseURL}/profile/new`;
    const [regular] = persistent!.pages();
    const isolated = await owner!.newContext();
    const privatePage = await isolated.newPage();
    await enter(regular!, url, '普通页原手填内容');
    await enter(privatePage, url, '隐私页原手填内容');

    await expect(connectAttachedPage({ cdpUrl, url })).rejects.toThrow(/多个标签页匹配[\s\S]*普通[\s\S]*隐私|多个标签页匹配[\s\S]*隐私[\s\S]*普通/);
    const attached = await connectAttachedPage({ cdpUrl, url, incognito: true, title: 'Profile' });
    await expect(attached.page.getByTestId('note')).toHaveValue('隐私页原手填内容');
    await attached.page.getByTestId('display_name').fill('仅修改隐私页');
    await attached.disconnect();

    await expect(privatePage.getByTestId('note')).toHaveValue('隐私页原手填内容');
    await expect(privatePage.getByTestId('display_name')).toHaveValue('仅修改隐私页');
    await expect(regular!.getByTestId('note')).toHaveValue('普通页原手填内容');
    await expect(regular!.getByTestId('display_name')).not.toHaveValue('仅修改隐私页');
  });

  test('精确地址优先，未命中不自动导航；显式要求时才创建新页', async ({ baseURL }) => {
    const url = `${baseURL}/profile/new`;
    const [regular] = persistent!.pages();
    await enter(regular!, url, '保留的原页面');
    const sibling = await persistent!.newPage();
    await enter(sibling, `${url}?variant=other`, '另一个实例');

    const attached = await connectAttachedPage({ cdpUrl, url });
    await expect(attached.page.getByTestId('note')).toHaveValue('保留的原页面');
    await attached.disconnect();

    const newUrl = `${baseURL}/delivery/new`;
    await expect(connectAttachedPage({ cdpUrl, url: newUrl })).rejects.toThrow('未找到匹配的已打开标签页');
    await expect(connectAttachedPage({
      cdpUrl, url: newUrl, openIfMissing: true, signal: AbortSignal.abort(new Error('附着已经取消')),
    })).rejects.toThrow('附着已经取消');
    expect(persistent!.pages()).toHaveLength(2);
    const opened = await connectAttachedPage({ cdpUrl, url: newUrl, openIfMissing: true });
    await expect(opened.page.getByRole('heading', { name: 'New delivery' })).toBeVisible();
    await opened.disconnect();
    await expect.poll(() => persistent!.pages().map(page => page.url()).sort()).toEqual([newUrl, url, `${url}?variant=other`].sort());
    await expect(regular!.getByTestId('note')).toHaveValue('保留的原页面');
  });

  test('CLI 原位填写普通与隔离隐私标签页，歧义保持两页原值', async ({ baseURL }, info) => {
    const url = `${baseURL}/profile/new`;
    const [regular] = persistent!.pages();
    const privatePage = await (await owner!.newContext()).newPage();
    let navigations = 0;
    let submissions = 0;
    for (const page of [regular!, privatePage]) {
      page.on('request', request => { if (request.method() === 'POST') submissions++; });
    }
    await enter(regular!, url, '普通窗口手填');
    regular!.on('framenavigated', frame => { if (frame === regular!.mainFrame()) navigations++; });
    const args = { cdpUrl, url, module: 'profile', caseId: 'PROFILE_002' };
    const normal = await runFill(info.outputPath('cli-normal'), args);
    expect(normal.code, normal.output).toBe(0);
    expect(normal.run?.status).toBe('filled');
    await expect(regular!.getByTestId('employee_code')).toHaveValue('000528');
    await expect(regular!.getByTestId('note')).toHaveValue('普通窗口手填');

    await enter(privatePage, url, '隐私窗口手填');
    const ambiguous = await runFill(info.outputPath('cli-ambiguous'), { ...args, caseId: 'PROFILE_001' });
    expect(ambiguous.code, ambiguous.output).toBe(1);
    expect(ambiguous.output).toContain('多个标签页匹配');
    await expect(regular!.getByTestId('employee_code')).toHaveValue('000528');
    await expect(privatePage.getByTestId('employee_code')).not.toHaveValue('000271');
    const isolated = await runFill(info.outputPath('cli-private'), { ...args, extra: ['--incognito'] });
    expect(isolated.code, isolated.output).toBe(0);
    await expect(privatePage.getByTestId('employee_code')).toHaveValue('000528');
    await expect(privatePage.getByTestId('note')).toHaveValue('隐私窗口手填');
    expect(navigations).toBe(0);
    expect(submissions).toBe(0);
    await expect(regular!.getByTestId('note')).toHaveValue('普通窗口手填');
    await info.attach('attached-cli-outcomes', { body: JSON.stringify({ normal, ambiguous, isolated }), contentType: 'application/json' });
  });

  test('CLI 附着失败仅保存目标截图，SIGINT 仅断开连接', async ({ baseURL }, info) => {
    const [page] = persistent!.pages();
    const deliveryUrl = `${baseURL}/delivery/new`;
    await page!.goto(deliveryUrl);
    const failed = await runFill(info.outputPath('cli-missing-city'), {
      cdpUrl, url: deliveryUrl, module: 'delivery', caseId: 'DELIVERY_COUNTRY_ONLY',
    });
    expect(failed.code, failed.output).toBe(1);
    expect(failed.evidence).toEqual(['failure.png', 'run.json']);
    expect(failed.run?.status).toBe('failed');
    await expect(page!.getByRole('combobox', { name: 'City' })).toHaveAttribute('data-value', '');
    await expect(page!.getByTestId('instructions')).toHaveValue('Keep delivery instructions');

    const profileUrl = `${baseURL}/profile/new`;
    await enter(page!, profileUrl, '中断后仍可编辑');
    await page!.getByTestId('employee_code').evaluate(element => element.remove());
    const interrupted = await runFill(info.outputPath('cli-interrupt'), {
      cdpUrl, url: profileUrl, module: 'profile', caseId: 'PROFILE_002', interruptAt: '[page.fill]',
    });
    expect(interrupted.code, interrupted.output).toBe(130);
    expect(interrupted.run?.status).toBe('interrupted');
    expect(interrupted.evidence).toEqual(['run.json']);
    await expect(page!.getByTestId('note')).toHaveValue('中断后仍可编辑');
    await page!.getByTestId('note').fill('中断后成功接手');
  });

  test('CLI --only-empty 按行保护已有明细单元格，并报告各行的保护与填写', async ({ baseURL }, info) => {
    const url = `${baseURL}/order/new`;
    const page = persistent!.pages()[0]!;
    await page.goto(url);
    const submissions: string[] = [];
    page.on('request', request => { if (request.method() === 'POST') submissions.push(request.url()); });
    for (const number of ['1', '2', '3']) {
      await page.getByRole('button', { name: 'Add item', exact: true }).click();
      await page.getByRole('spinbutton', { name: 'Line number', exact: true }).fill(number);
      await page.getByRole('button', { name: 'Insert line', exact: true }).click();
    }
    const first = page.getByTestId('line-1');
    const other = page.getByTestId('line-2');
    const third = page.getByTestId('line-3');
    await first.getByTestId('sku').fill('000999');
    await other.getByTestId('sku').fill('000111');
    await third.getByTestId('quantity').fill('0');

    const result = await runFill(info.outputPath('cli-order'), {
      cdpUrl, url, module: 'order', caseId: 'ORDER_001', extra: ['--only-empty'],
    });
    expect(result.code, result.output).toBe(0);
    await expect(first.getByTestId('sku')).toHaveValue('000999');
    await expect(first.getByTestId('quantity')).toHaveValue('1');
    await expect(other.getByTestId('sku')).toHaveValue('000111');
    await expect(other.getByTestId('quantity')).toHaveValue('');
    await expect(third.getByTestId('sku')).toHaveValue('000378');
    await expect(third.getByTestId('quantity')).toHaveValue('0');
    expect(submissions).toEqual([]);
    expect(result.run?.steps.find(step => step.step === 'page.comparison')?.detail).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineNo: 1, field: 'sku', action: '跳过(已有值)', before: '000999', after: '000999', changed: false }),
      expect.objectContaining({ lineNo: 1, field: 'quantity', action: '填写', before: null, after: 1, changed: true }),
      expect.objectContaining({ lineNo: 2, field: 'sku', action: '跳过', before: '000111', after: '000111', changed: false }),
      expect.objectContaining({ lineNo: 3, field: 'sku', action: '填写', before: '', after: '000378', changed: true }),
      expect.objectContaining({ lineNo: 3, field: 'quantity', action: '跳过(已有值)', before: 0, after: 0, changed: false }),
    ]));
  });
});

test('CDP 仅接受回环浏览器端点，拒绝身份信息和具体标签页端点', async () => {
  expect(parseCdpEndpoint('http://127.0.0.1:9222').href).toBe('http://127.0.0.1:9222/');
  expect(parseCdpEndpoint('ws://[::1]:9222/devtools/browser/fixture').hostname).toBe('[::1]');
  for (const value of [
    'https://example.invalid:9222', 'http://operator:token@localhost:9222',
    'http://127.0.0.1:9222/with-path', 'ws://127.0.0.1:9222/devtools/page/abc',
  ]) {
    await expect(probeCdpEndpoint(value)).rejects.toThrow('回环地址的浏览器端点');
  }
});

test('明细覆盖保护拒绝缺失或歧义的页面回读，离线预览保留候选明细', async () => {
  const data = selectCase(await loadWorkbook('data/demo/order.xlsx', orderModule.schema, {
    runId: 'item-protection', timeZone: 'Asia/Shanghai',
  }), 'ORDER_001');
  const selection = { onlyEmpty: true };
  expect(selectFill(data, orderModule, selection).effective.items).toEqual(data.items);
  expect(() => selectFill(data, orderModule, selection, {})).toThrow('未返回页面明细');
  expect(() => selectFill(data, orderModule, selection, { items: [
    { line_no: 1, sku: '000001', quantity: 0 }, { line_no: 1, sku: '', quantity: null },
  ] })).toThrow('行号必须为唯一正整数');
  expect(() => selectFill(data, orderModule, selection, { items: [
    { line_no: 1, sku: '000001' },
  ] })).toThrow('未返回待填字段');
});
