import { execFile } from 'node:child_process';
import { readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { probePage } from '../src/core/probe.ts';
import { diffProbeSnapshots, readProbeSnapshot, saveProbeSnapshot } from '../src/core/probe-snapshot.ts';

const execute = promisify(execFile);
const cli = resolve('src/cli.ts');

// Trace snapshots and screenshots collect page content independently of the probe.
test.use({ trace: 'off', screenshot: 'off' });

async function serve(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('本地探针验收服务未启动');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())),
  };
}

function documentOf(body: string, title = 'Probe fixture') {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
}

const readSentinel = `<script>
for (const element of document.querySelectorAll('input,textarea,select,option')) {
  for (const key of ['value', 'checked', 'selected', 'selectedIndex', 'selectedOptions']) {
    const original = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), key);
    if (!original || !original.get) continue;
    Object.defineProperty(element, key, {
      get() { document.body.dataset.probeRead = 'yes'; return original.get.call(this); },
      set: original.set,
    });
  }
}
for (const event of ['input', 'change', 'click', 'submit']) {
  document.addEventListener(event, () => { document.body.dataset.probeActed = 'yes'; });
}
</script>`;

test('探针只扫描顶层范围内的可见同源 frame，忽略跨域文档和实际控件值', async ({ playwright }, info) => {
  const cross = await serve((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(documentOf('<input data-testid="cross-document-control" value="private-cross-value">'));
  });
  const fixture = await serve((request, response) => {
    response.setHeader('content-type', 'text/html');
    switch (new URL(request.url ?? '/', 'http://localhost').pathname) {
      case '/outer':
        response.end(documentOf(`<form aria-label="Outer form"><label>Outer password
          <input type="password" data-testid="frame-control" value="private-frame-password"></label></form>
          <iframe name="inner-frame" id="inner-id" src="/inner?ref=private-inner-query"></iframe>${readSentinel}`));
        break;
      case '/inner':
        response.end(documentOf(`<h2>Nested structure</h2><form aria-label="Inner form">
          <select data-testid="nested-select"><option value="PUBLIC">Public option</option>
          <option value="NEXT" selected>Another option</option></select>
          <input data-testid="nested-control" aria-label="private-inner-query" value="private-inner-value">
          <p role="alert" id="nested-error">private-inner-alert</p></form>${readSentinel}`));
        break;
      case '/outside':
      case '/hidden':
        response.end(documentOf('<input data-testid="outside-control">'));
        break;
      default:
        response.end(documentOf(`<section id="scope"><input data-testid="top-control" value="private-top-value">
          <iframe data-testid="outer-frame" name="outer-name" src="/outer"></iframe>
          <iframe title="cross-frame" src="${cross.origin}/cross?token=private-cross-query"></iframe>
          <iframe data-testid="hidden-frame" hidden src="/hidden"></iframe></section>
          <iframe id="outside-frame" src="/outside"></iframe>${readSentinel}`));
    }
  });
  const profile = info.outputPath('frame-profile');
  const context = await playwright.chromium.launchPersistentContext(profile, { args: ['--remote-debugging-port=0'] });
  try {
    const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
    const url = `${fixture.origin}/fixture`;
    const page = context.pages()[0]!;
    await page.goto(url);
    const observedRequests: string[] = [];
    page.on('request', request => { observedRequests.push(request.url()); });
    const options = {
      environment: { baseUrl: fixture.origin, timeZone: 'Asia/Shanghai', manualLogin: false },
      attach: { cdpUrl: `http://127.0.0.1:${port}`, url },
    };
    const scoped = await probePage({ ...options, scope: '#scope' });
    expect(scoped.frames).toEqual([
      { framePath: ['outer-frame'], origin: fixture.origin, crossOrigin: false },
      { framePath: ['outer-frame', 'inner-frame'], origin: fixture.origin, crossOrigin: false },
      { framePath: ['cross-frame'], crossOrigin: true, skipped: true },
    ]);
    expect(scoped.controls.map(control => [control.testId, control.framePath])).toEqual([
      ['top-control', undefined], ['frame-control', ['outer-frame']],
      ['nested-select', ['outer-frame', 'inner-frame']], ['nested-control', ['outer-frame', 'inner-frame']],
    ]);
    expect(scoped.forms).toMatchObject([
      { label: 'Outer form', framePath: ['outer-frame'] }, { label: 'Inner form', framePath: ['outer-frame', 'inner-frame'] },
    ]);
    expect(scoped.validationRegions).toMatchObject([{ id: 'nested-error', framePath: ['outer-frame', 'inner-frame'] }]);
    expect(scoped.controls.find(control => control.testId === 'nested-select')?.options).toEqual([
      { value: 'PUBLIC', label: 'Public option' }, { value: 'NEXT', label: 'Another option' },
    ]);
    expect(JSON.stringify(scoped)).not.toMatch(/private-|selected|cross-document-control|hidden-frame|outside-control/);
    const wholePage = await probePage(options);
    expect(wholePage.controls).toContainEqual(expect.objectContaining({ testId: 'outside-control', framePath: ['outside-frame'] }));
    const config = info.outputPath('site.json');
    await writeFile(config, JSON.stringify({ unregistered: { fixture: options.environment } }));
    const { stdout } = await execute(process.execPath, [cli, 'probe', '--url', url, '--cdp', options.attach.cdpUrl,
      '--config', config, '--no-frames', '--json']);
    expect(JSON.parse(stdout)).toMatchObject({ frames: [], controls: [expect.objectContaining({ testId: 'top-control' })] });
    for (const frame of page.frames().filter(frame => !frame.url().startsWith(cross.origin))) {
      expect(await frame.locator('body').getAttribute('data-probe-read')).toBeNull();
      expect(await frame.locator('body').getAttribute('data-probe-acted')).toBeNull();
    }
    expect(observedRequests).toEqual([]);
    expect(page.url()).toBe(url);
  } finally {
    await context.close();
    await fixture.close();
    await cross.close();
  }
});

test('CLI 以 0600 保存结构，识别交互后的字段增减、状态、级联选项及重复键', async ({ playwright }, info) => {
  const fixture = await serve((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(documentOf(`<form>
      <label>Yes<input type="radio" name="branch" id="" aria-label="Yes"></label>
      <label>No<input type="radio" name="branch" aria-label="No" checked></label>
      <input data-testid="added" hidden>
      <input id="removed">
      <input data-testid="choice" id="initial-choice">
      <input placeholder="Same signature">
      <input placeholder="Same signature">
      <select id="cascade"><option value="BASE">Base</option><option value="OLD">Old</option></select>
    </form><script>
      const [yes, no] = document.querySelectorAll('[name="branch"]');
      yes.addEventListener('change', () => {
        document.querySelector('[data-testid="added"]').hidden = false;
        document.querySelector('#removed').hidden = true;
        const choice = document.querySelector('[data-testid="choice"]');
        choice.id = 'changed-choice';
        choice.required = true;
        no.disabled = true;
        document.querySelectorAll('[placeholder="Same signature"]')[1].required = true;
        document.querySelector('#cascade').options[1] = new Option('New', 'NEW');
      });
    </script>`));
  });
  const profile = info.outputPath('diff-profile');
  const context = await playwright.chromium.launchPersistentContext(profile, { args: ['--remote-debugging-port=0'] });
  try {
    const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
    const url = `${fixture.origin}/switch`;
    const page = context.pages()[0]!;
    await page.goto(url);
    const config = info.outputPath('config.json');
    await writeFile(config, JSON.stringify({ fixture: { local: {
      baseUrl: fixture.origin, timeZone: 'Asia/Shanghai', cdpUrl: `http://127.0.0.1:${port}`,
    } } }));
    const run = (...args: string[]) => execute(process.execPath,
      [cli, 'probe', '--url', url, '--config', config, '--json', ...args], { timeout: 10_000 });
    // The installed bin changes its working directory; relative snapshot paths remain relative to the caller.
    const bin = info.outputPath('pageseed');
    await symlink(cli, bin);
    const baseline = info.outputPath('baseline.json');
    const { stdout: initial } = await execute(process.execPath,
      [bin, 'probe', '--url', url, '--config', config, '--json', '--save', 'baseline.json'], { cwd: info.outputDir, timeout: 10_000 });
    const starting = await readFile(baseline, 'utf8');
    expect((await stat(baseline)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(starting)).toEqual({ ...JSON.parse(initial), schemaVersion: 1 });
    await expect(run('--save', baseline)).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('快照路径已存在') });
    expect(await readFile(baseline, 'utf8')).toBe(starting);

    await page.getByRole('radio', { name: 'Yes', exact: true }).check();
    const live = info.outputPath('live.json');
    const { stdout } = await run('--diff', baseline, '--save', live);
    const { diff, ...metadata } = JSON.parse(stdout);
    expect(JSON.parse(await readFile(live, 'utf8'))).toEqual({ ...metadata, schemaVersion: 1 });
    expect(diff).toMatchObject({
      baseline,
      added: [{ testId: 'added' }], removed: [{ id: 'removed' }],
      changedState: [
        { key: '[]::name:branch:radio:No', control: { label: 'No' }, before: { disabled: false }, after: { disabled: true } },
        { key: '[]::testid:choice', control: { id: 'changed-choice' }, before: { required: false }, after: { required: true } },
        { key: expect.stringMatching(/::fallback:.*#2$/), before: { required: false }, after: { required: true } },
      ],
      changedOptions: [{ key: '[]::id:cascade', addedOptions: [{ value: 'NEW', label: 'New' }],
        removedOptions: [{ value: 'OLD', label: 'Old' }] }],
    });
    expect(JSON.parse((await run('--diff', live)).stdout).diff).toEqual({
      baseline: live, added: [], removed: [], changedState: [], changedOptions: [],
    });
  } finally {
    await context.close();
    await fixture.close();
  }
});

test('不合规快照与禁止来源在 CDP 连接前拦截，错误省略伪造值', async ({}, info) => {
  let requests = 0;
  const observer = await serve((_request, response) => { requests++; response.end(); });
  try {
    const config = info.outputPath('config.json');
    const allowed = 'https://allowed.example.invalid';
    const blocked = 'https://blocked.example.invalid';
    await writeFile(config, JSON.stringify({ fixture: { local: {
      baseUrl: allowed, allowedOrigins: [blocked], blockedOrigins: [blocked],
      timeZone: 'Asia/Shanghai', cdpUrl: observer.origin,
    } } }));
    const baseline = info.outputPath('unsafe.json');
    const run = (url: string, ...args: string[]) => execute(process.execPath,
      [cli, 'probe', '--url', url, '--config', config, '--json', ...args], { timeout: 10_000 });
    const metadata = {
      title: undefined, pathname: '/fixture', urlPattern: '/fixture',
      headings: [], forms: [], controls: [], validationRegions: [], frames: [],
    };
    const passwordField = { tag: 'input', type: 'password', disabled: false, required: false };
    for (const payload of [
      { schemaVersion: 2, ...metadata },
      { schemaVersion: 1, controls: [] },
      { schemaVersion: 1, ...metadata, controls: [{ ...passwordField, currentValue: 'fixture-secret' }] },
      { schemaVersion: 1, ...metadata, controls: [{ ...passwordField, options: [{ value: 'fixture-secret' }] }] },
      { schemaVersion: 1, ...metadata, controls: [{ tag: 'select', disabled: false, required: false,
        options: [{ value: 'PUBLIC', label: 'Public', selected: true }] }] },
    ]) {
      await writeFile(baseline, JSON.stringify(payload));
      const rejected = run(`${allowed}/fixture`, '--diff', baseline);
      await expect(rejected).rejects.toMatchObject({
        code: 1, stdout: expect.stringMatching(/schemaVersion 1/),
      });
      await expect(rejected).rejects.not.toMatchObject({ stdout: expect.stringContaining('fixture-secret') });
      await expect(rejected).rejects.not.toMatchObject({ stderr: expect.stringContaining('fixture-secret') });
    }
    const valid = await saveProbeSnapshot(info.outputPath('valid.json'), metadata);
    const unsafeOut = info.outputPath('blocked.json');
    const denied = run(`${blocked}/fixture?secret=fixture-secret`, '--diff', valid, '--save', unsafeOut);
    await expect(denied).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('blockedOrigins') });
    await expect(denied).rejects.not.toMatchObject({ stdout: expect.stringContaining('fixture-secret') });
    await expect(denied).rejects.not.toMatchObject({ stderr: expect.stringContaining('fixture-secret') });
    await expect(stat(unsafeOut)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(requests).toBe(0);
  } finally {
    await observer.close();
  }
});

test('申报 B 章的同源 iframe 在手动切换条件题后生成只读结构差异', async ({ baseURL, playwright, request }, info) => {
  const created = await request.post('/filing', { data: { title: '结构探针样例', category: 'GENERAL', correlation_ref: 'probe-chapter-b' } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const enabled = await request.post(`/filing/${id}/admin`, { data: { section_a: false, section_b: true, submit_ref: 'probe-enable-b' } });
  expect(enabled.status()).toBe(200);

  const profile = info.outputPath('section-b-cdp');
  const context = await playwright.chromium.launchPersistentContext(profile, { args: ['--remote-debugging-port=0'] });
  try {
    const url = `${baseURL}/filing/${id}/section/b`;
    const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
    const page = context.pages()[0]!;
    await page.goto(url);
    const frameId = 'filing-section-b-frame';
    const frame = page.getByTestId(frameId).contentFrame();
    await expect(frame.getByRole('radio', { name: 'No', exact: true })).toBeChecked();
    const options = { environment: { baseUrl: baseURL!, timeZone: 'Asia/Shanghai', manualLogin: false },
      attach: { cdpUrl: `http://127.0.0.1:${port}`, url } };
    const requests: string[] = [];
    page.on('request', event => { requests.push(event.method()); });
    const before = await saveProbeSnapshot(info.outputPath('chapter-b.json'), await probePage(options));
    const baseline = await readProbeSnapshot(before);
    const note = frame.getByTestId('secondary_notes');
    await frame.getByRole('radio', { name: 'Yes', exact: true }).check();
    await note.fill('仅在表单中的测试内容');
    const opened = await probePage(options);
    expect(diffProbeSnapshots(before, baseline, opened).added).toContainEqual(expect.objectContaining({
      testId: 'secondary_notes', framePath: [frameId],
    }));
    expect(JSON.stringify(opened)).not.toContain('仅在表单中的测试内容');
    await frame.getByRole('radio', { name: 'No', exact: true }).check();
    await expect(note).toBeHidden();
    await expect(note).toHaveValue('');
    expect(diffProbeSnapshots(before, opened, await probePage(options)).removed).toContainEqual(expect.objectContaining({
      testId: 'secondary_notes', framePath: [frameId],
    }));
    expect(requests).toEqual([]);
    expect(await (await request.get(`/api/filings/${id}`)).json()).toMatchObject({ sectionB: null });
  } finally {
    await context.close();
  }
});
