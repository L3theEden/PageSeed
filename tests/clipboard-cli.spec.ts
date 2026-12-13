import { execFile } from 'node:child_process';
import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { temporaryProject } from './support/project.ts';
import { expect, test } from '@playwright/test';

const execute = promisify(execFile);

test('全局命令在仓库外读取剪贴板网址，并且只在读回成功后复制业务 ID', async ({ playwright, baseURL, request }, info) => {
  test.skip(process.platform !== 'darwin', '系统剪贴板旗标使用 macOS 命令');
  const project = info.outputPath('linked-project');
  const cwd = info.outputPath('outside-project');
  for (const path of [project, cwd]) await mkdir(path, { recursive: true });
  await temporaryProject(project);
  for (const path of ['config/environments.json', 'data/demo/profile.xlsx']) await cp(resolve(path), `${project}/${path}`);
  const bin = `${cwd}/pageseed`;
  await symlink(`${project}/src/cli.ts`, bin);

  // The subprocess exercises the system-command arguments but never accesses the user's pasteboard.
  const preload = info.outputPath('clipboard-preload.mjs');
  const clipboardLog = info.outputPath('clipboard-actions.jsonl');
  await writeFile(preload, `
import processCommand from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const original = processCommand.execFileSync;
processCommand.execFileSync = (file, ...args) => {
  if (file === '/usr/bin/pbpaste') {
    appendFileSync(process.env.PAGESEED_TEST_CLIPBOARD_LOG, JSON.stringify({ action: 'read' }) + '\\n');
    return process.env.PAGESEED_TEST_CLIPBOARD_VALUE;
  }
  if (file === '/usr/bin/pbcopy') {
    appendFileSync(process.env.PAGESEED_TEST_CLIPBOARD_LOG, JSON.stringify({ action: 'write', value: args[0].input }) + '\\n');
    return '';
  }
  return original(file, ...args);
};
syncBuiltinESMExports();
`);
  const profile = info.outputPath('isolated-chromium');
  const context = await playwright.chromium.launchPersistentContext(profile, { args: ['--remote-debugging-port=0'] });
  try {
    const [port] = (await readFile(`${profile}/DevToolsActivePort`, 'utf8')).split('\n');
    const url = `${baseURL}/profile/new`;
    await writeFile(`${project}/config/environments.local.json`, JSON.stringify({
      demo: { local: { baseUrl: baseURL, cdpUrl: `http://127.0.0.1:${port}` } },
    }));
    const page = context.pages()[0]!;
    await page.goto(url);
    await page.getByTestId('note').fill('保留手填备注');
    const env = {
      ...process.env,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(preload).href}`].filter(Boolean).join(' '),
      PAGESEED_TEST_CLIPBOARD_LOG: clipboardLog,
      PAGESEED_TEST_CLIPBOARD_VALUE: `${url}\n`,
    };
    const run = (...args: string[]) => execute(bin, args, { cwd, env, timeout: 14_000 });
    const attachment = await run('fill', '--url-clip', '--case', 'PROFILE_002', '--json');
    expect(JSON.parse(attachment.stdout).runs[0]).toMatchObject({ module: 'profile', status: 'filled' });
    await expect(page.getByTestId('employee_code')).toHaveValue('000528');
    await expect(page.getByTestId('note')).toHaveValue('保留手填备注');
    await expect(run('seed', '--system', 'demo', '--module', 'profile', '--case', 'PROFILE_INVALID', '--copy-id')).rejects.toMatchObject({ code: 1 });
    expect((await readFile(clipboardLog, 'utf8')).trim()).toBe('{"action":"read"}');

    const seed = await run('seed', '--system', 'demo', '--module', 'profile', '--case', 'PROFILE_001', '--copy-id', '--json');
    const outcome = JSON.parse(seed.stdout).runs[0].outcome;
    expect(outcome).toMatchObject({ status: 'created' });
    const created = await request.get(`/api/profiles/${outcome.businessId}`);
    expect(created.ok()).toBe(true);
    expect(await created.json()).toMatchObject({ employee_code: '000271' });
    const actions = (await readFile(clipboardLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(actions).toEqual([{ action: 'read' }, { action: 'write', value: outcome.businessId }]);
    const adapter = `${project}/src/systems/demo/modules/profile/page.ts`;
    await writeFile(adapter, (await readFile(adapter, 'utf8')).replace('seed: submitProfile,', `
      seed: submitProfile,
      async prepareSeed() {
        return { async beforeOpen() {
          return { status: 'created', verified: false, businessId: 'failed-verification', evidence: {} };
        } };
      },`));
    await expect(run('seed', '--system', 'demo', '--module', 'profile', '--case', 'PROFILE_001', '--copy-id'))
      .rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('独立验收未通过') });
    expect((await readFile(clipboardLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line))).toEqual(actions);
    env.PAGESEED_TEST_CLIPBOARD_VALUE = url;
    await writeFile(`${project}/config/environments.local.json`, JSON.stringify({
      _defaults: { blockedOrigins: [baseURL] },
      demo: { local: { baseUrl: baseURL, cdpUrl: 'http://127.0.0.1:1' } },
    }));
    await expect(run('fill', '--url-clip', '--case', 'PROFILE_002'))
      .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('blockedOrigins') });
  } finally {
    await context.close();
  }
});
