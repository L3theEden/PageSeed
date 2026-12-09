import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { probePage } from '../src/core/probe.ts';
import { resolveEnvironmentByUrl } from '../src/core/route.ts';

const execute = promisify(execFile);

// Playwright trace snapshots inspect form values, independently of the command under test.
test.use({ trace: 'off', screenshot: 'off' });

test('只读探针从现有档案、配送与订单标签采集字段结构，排除业务值和查询串', async ({ baseURL, playwright }, info) => {
  const profile = info.outputPath('cdp-profile');
  const context = await playwright.chromium.launchPersistentContext(profile, { args: ['--remote-debugging-port=0'] });
  try {
    const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
    const cdpUrl = `http://127.0.0.1:${port}`;
    const environment = { baseUrl: baseURL!, timeZone: 'Asia/Shanghai', manualLogin: false };
    const urls = ['profile', 'delivery', 'order'].map(type => `${baseURL}/${type}/new?request_code=private-query-value`);
    const pages = [context.pages()[0]!, await context.newPage(), await context.newPage()];
    await Promise.all(pages.map((page, index) => page.goto(urls[index]!)));

    const order = pages[2]!;
    await order.getByRole('button', { name: 'Add item', exact: true }).click();
    await order.getByRole('spinbutton', { name: 'Line number', exact: true }).fill('37');
    await order.getByRole('button', { name: 'Insert line', exact: true }).click();
    await order.getByTestId('line-37').getByTestId('sku').fill('private-sku-value');
    await order.getByTestId('instructions').fill('private-order-field-value');
    await order.getByTestId('priority').selectOption('URGENT');
    await order.evaluate(() => {
      document.title += ` ${location.search}`;
      const form = document.querySelector('form')!;
      const fixture = document.createElement('div');
      fixture.innerHTML = '<label>Password<input type="password" data-testid="sensitive-fixture"></label>' +
        '<label>Public note<div contenteditable="true" role="textbox">private-editable-value</div></label>' +
        '<div role="alert" id="validation-fixture">private-validation-message</div>' +
        '<input type="hidden" name="private-hidden-field" value="private-hidden-value">';
      form.append(fixture);
      fixture.querySelector('input')!.value = 'private-password-value';
      for (const input of form.querySelectorAll('input,textarea,select')) {
        const old = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!;
        Object.defineProperty(input, 'value', {
          get() { document.body.dataset.probeReadValue = 'true'; return old.get!.call(this); },
          set(value: string) { old.set!.call(this, value); },
        });
      }
      for (const action of ['click', 'input', 'change', 'submit']) {
        form.addEventListener(action, () => { document.body.dataset.probeActed = 'true'; });
      }
    });
    const requests: string[] = [];
    for (const page of pages) page.on('request', request => requests.push(request.url()));
    const observed = await Promise.all(urls.map((url, index) => probePage({
      environment,
      attach: { cdpUrl, url },
      scope: index === 2 ? 'form' : undefined,
    })));
    const [person, delivery, newOrder] = observed;
    const config = info.outputPath('pilot.json');
    await writeFile(config, JSON.stringify({ unregistered: { lab: { ...environment, cdpUrl } } }));
    const { stdout } = await execute(process.execPath, ['src/cli.ts', 'probe', '--url', urls[2]!,
      '--config', config, '--scope', 'form', '--json'], { timeout: 10_000 });
    expect(JSON.parse(stdout)).toEqual(JSON.parse(JSON.stringify(newOrder)));
    expect(person).toMatchObject({
      pathname: '/profile/new', urlPattern: '/profile/new',
      headings: expect.arrayContaining([expect.objectContaining({ label: 'Profile' })]),
      controls: expect.arrayContaining([expect.objectContaining({
        tag: 'input', role: 'textbox', label: 'Employee code', name: 'employee_code', testId: 'employee_code', required: true,
      })]),
    });
    expect(delivery!.controls).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'combobox', label: 'Country', testId: 'country' }),
      expect.objectContaining({ role: 'combobox', label: 'City', testId: 'delivery-city' }),
    ]));
    expect(newOrder!.forms).toEqual([expect.objectContaining({ role: 'form', label: 'New order', formIndex: 0 })]);
    expect(newOrder!.controls).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'combobox', name: 'priority', formIndex: 0, options: expect.arrayContaining([
        expect.objectContaining({ value: 'NORMAL' }), expect.objectContaining({ value: 'URGENT' }),
      ]) }),
      expect.objectContaining({ testId: 'sku' }),
      expect.objectContaining({ type: 'password', label: 'Password', testId: 'sensitive-fixture' }),
    ]));
    expect(newOrder!.validationRegions).toContainEqual(expect.objectContaining({ id: 'validation-fixture', role: 'alert' }));
    expect(JSON.stringify(observed)).not.toMatch(/private-|selected|Keep this note|United States|New York/);
    expect(await order.locator('body').getAttribute('data-probe-read-value')).toBeNull();
    expect(await order.locator('body').getAttribute('data-probe-acted')).toBeNull();
    expect(requests).toEqual([]);
    expect(pages.map(page => page.url())).toEqual(urls);
    expect(context.pages()).toHaveLength(3);

    await expect(probePage({ environment, attach: { cdpUrl, url: urls[2]! }, scope: '#' }))
      .rejects.toThrow('--scope 需要有效的 CSS');
    await expect(probePage({ environment, attach: { cdpUrl, url: urls[2]! }, scope: '#missing' }))
      .rejects.toThrow('--scope 未匹配');
    await expect(probePage({ environment, attach: { cdpUrl, url: `${baseURL}/order/new` } }))
      .rejects.toThrow(/^未找到匹配的已打开标签页。请在浏览器中打开表单。$/);
  } finally {
    await context.close();
  }
});

test('陌生系统虽未注册仍能解析授权来源，黑名单与未知来源在 CDP 请求前拒绝', async () => {
  let requests = 0;
  const observer = createServer((_request, response) => { requests++; response.end(); });
  await new Promise<void>((resolve, reject) => {
    observer.once('error', reject);
    observer.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = observer.address();
    if (!address || typeof address === 'string') throw new Error('测试 CDP 观察端点启动失败');
    const cdpUrl = `http://127.0.0.1:${address.port}`;
    const baseUrl = 'https://approved.example.invalid';
    const blocked = 'https://blocked.example.invalid';
    const environment = {
      baseUrl, timeZone: 'Asia/Shanghai', manualLogin: false,
      allowedOrigins: [blocked], blockedOrigins: [blocked],
    };
    expect(resolveEnvironmentByUrl(`${baseUrl}/unregistered`, { pilot: { lab: environment } }))
      .toMatchObject({ system: 'pilot', env: 'lab' });
    await expect(probePage({ environment, attach: { cdpUrl, url: `${blocked}/create?token=private-query` } }))
      .rejects.toThrow(/^目标来源 https:\/\/blocked.example.invalid 命中 blockedOrigins，操作已拦截$/);
    await expect(probePage({ environment, attach: { cdpUrl, url: 'https://unknown.example.invalid/create' } }))
      .rejects.toThrow('未列入当前环境');
    expect(requests).toBe(0);
  } finally {
    await new Promise<void>((resolve, reject) => observer.close(error => error ? reject(error) : resolve()));
  }
});
