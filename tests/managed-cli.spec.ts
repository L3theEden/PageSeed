import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { connectAttachedPage } from '../src/core/attach.ts';
import { reservePort, startMockDemo } from './support/mock-demo.ts';

const executable = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const sample = fileURLToPath(new URL('../data/demo/profile.xlsx', import.meta.url));
const playwrightModule = new URL('../node_modules/@playwright/test/index.mjs', import.meta.url).href;

async function terminal(cwd: string, port: number, ...command: string[]) {
  const hook = join(cwd, `observe-${port}.mjs`);
  const driver = join(cwd, 'terminal.expect');
  // Give the test process a local view of the managed window without adding a debug option to PageSeed.
  await writeFile(hook, `
    import { chromium } from ${JSON.stringify(playwrightModule)};
    const launch = chromium.launch.bind(chromium);
    chromium.launch = options => launch({ ...options, args: [
      ...(options.args ?? []), '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=${port}'
    ] });
  `);
  await writeFile(driver, `
    spawn -noecho {*}$argv
    proc forward_line {} {
      if {[gets stdin line] >= 0} { send -- "$line\\r" }
      if {[eof stdin]} { fileevent stdin readable {} }
    }
    fileevent stdin readable forward_line
    set timeout -1
    expect eof
    exit [lindex [wait] 3]
  `);
  const child = spawn('/usr/bin/expect', [driver, process.execPath, executable, ...command], {
    cwd,
    env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` },
    stdio: 'pipe',
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', data => { output += data; });
  }
  child.stdin.on('error', () => {});
  const finished = once(child, 'close').then(([code]) => code as number | null);
  return {
    cdpUrl: `http://127.0.0.1:${port}`,
    output: () => output,
    send: (line: string) => child.stdin.write(`${line}\n`),
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      return finished;
    },
    finished,
  };
}

async function targetId(page: Page): Promise<string> {
  const session = await page.context().newCDPSession(page);
  try {
    return (await session.send('Target.getTargetInfo')).targetInfo.targetId;
  } finally {
    await session.detach();
  }
}

test('macOS 终端保存登录态，后续 Fill 无需登录并用同一标签页连续填写', async ({}, info) => {
  test.skip(process.platform !== 'darwin', '运行和终端行为验收以 macOS 为准');
  test.setTimeout(45_000);
  const demo = await startMockDemo();
  const cwd = info.outputPath('cli-workspace');
  await mkdir(cwd, { recursive: true });
  const config = join(cwd, 'environments.json');
  const stateFile = join(cwd, '.auth/demo/auth.json');
  await writeFile(config, JSON.stringify({ demo: { auth: {
    baseUrl: demo.baseUrl, timeZone: 'Asia/Shanghai', loginUrl: '/login', loginCheckUrl: '/profile/new',
    loginDetection: { urlPrefix: '/login' },
  } } }));
  const flags = ['--system', 'demo', '--env', 'auth', '--config', config];
  let signing: Awaited<ReturnType<typeof terminal>> | undefined;
  let filling: Awaited<ReturnType<typeof terminal>> | undefined;
  try {
    signing = await terminal(cwd, await reservePort(), 'login', ...flags);
    await expect.poll(signing.output).toContain('请在窗口中完成登录和 MFA');
    const auth = await connectAttachedPage({ cdpUrl: signing.cdpUrl, url: `${demo.baseUrl}/login` });
    try {
      await auth.page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(auth.page.getByRole('heading', { name: 'Demo forms', exact: true })).toBeVisible();
    } finally {
      await auth.disconnect();
    }
    signing.send('');
    expect(await signing.finished, signing.output()).toBe(0);
    expect(signing.output()).toContain('会话已保存并验证');
    const sessionMode = (await stat(stateFile)).mode & 0o777;
    expect(sessionMode).toBe(0o600);

    filling = await terminal(cwd, await reservePort(), 'fill', ...flags, '--module', 'profile', '--data', sample, '--case', 'PROFILE_001');
    await expect.poll(filling.output).toContain('输入下一条 case_id');
    const form = await connectAttachedPage({ cdpUrl: filling.cdpUrl, url: `${demo.baseUrl}/profile/new` });
    try {
      await expect(form.page.getByTestId('employee_code')).toHaveValue('000271');
      const first = await targetId(form.page);
      filling.send('PROFILE_002');
      await expect.poll(() => filling!.output().split('输入下一条 case_id').length - 1).toBe(2);
      expect(await targetId(form.page)).toBe(first);
      await expect(form.page.getByTestId('employee_code')).toHaveValue('000528');
      expect(filling.output()).not.toContain('请在浏览器完成登录');
      await info.attach('same-tab', {
        body: JSON.stringify({ cases: ['PROFILE_001', 'PROFILE_002'], sameTarget: first, sessionMode: sessionMode.toString(8) }),
        contentType: 'application/json',
      });
    } finally {
      await form.disconnect();
    }
    filling.send('');
    expect(await filling.finished, filling.output()).toBe(0);
    const runs = join(cwd, 'output/runs');
    const cases = await Promise.all((await readdir(runs)).map(async runId => {
      const record = JSON.parse(await readFile(join(runs, runId, 'run.json'), 'utf8'));
      return [record.requestedCase, record.status];
    }));
    expect(cases.sort()).toEqual([['PROFILE_001', 'filled'], ['PROFILE_002', 'filled']]);
  } finally {
    await signing?.stop();
    await filling?.stop();
    await demo.stop();
    await rm(stateFile, { force: true });
  }
});
