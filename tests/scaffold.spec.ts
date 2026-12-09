import { execFile } from 'node:child_process';
import { cp, mkdir, readdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import { scaffold } from '../src/core/scaffold.ts';

const exec = promisify(execFile);

test('脚手架在独立项目中生成可接入的骨架，验证从模板到已有标签页原位填写', async ({ playwright, baseURL }, info) => {
  const root = info.outputPath('temporary-project');
  await mkdir(root, { recursive: true });
  await Promise.all([
    cp('src', join(root, 'src'), { recursive: true }),
    cp('package.json', join(root, 'package.json')),
    symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir'),
  ]);
  const cli = (...args: string[]) => exec(process.execPath, ['src/cli.ts', ...args], { cwd: root, timeout: 10_000 });
  const started = performance.now();

  const system = JSON.parse((await cli('scaffold', 'system', 'pilot')).stdout.trim());
  expect(system.files).toEqual(['src/systems/pilot/AGENTS.md', 'src/systems/pilot/README.md']);

  const module = JSON.parse((await cli('scaffold', 'module', 'pilot', 'employee-form')).stdout.trim());
  expect(module.files).toContain('tests/pilot-employee-form.spec.ts');
  expect(module.files).toContain('data/pilot/employee-form.xlsx');
  expect(module.files).toContain('src/systems/scaffolded-registry.ts');

  const app = join(root, 'src/systems/pilot/modules/employee-form/page.ts');
  const appSource = await readFile(app, 'utf8');
  await writeFile(app, appSource
    .replace('/confirmed-form-route/employee-form', '/profile/new')
    .replace('Confirmed form title', 'Profile')
    .replace('confirmed-business-code', 'employee_code'));
  const registry = await readFile(join(root, 'src/systems/scaffolded-registry.ts'), 'utf8');
  expect(registry).toContain("from './pilot/modules/employee-form/page.ts'");
  const config = join(root, 'config.json');
  const pilot = { baseUrl: baseURL, timeZone: 'Asia/Shanghai' };
  await writeFile(config, JSON.stringify({
    pilot: { local: pilot },
    demo: { local: { baseUrl: 'http://demo.example.invalid', timeZone: 'Asia/Shanghai' } },
  }));
  await cp('data/profile.xlsx', join(root, 'data/profile.xlsx'));
  await expect(cli('cases', '--config', config, '--module', 'employee-form'))
    .rejects.toMatchObject({ stderr: expect.stringMatching(/--system.*demo、pilot/) });
  expect((await cli('cases', '--config', config, '--system', 'demo', '--module', 'profile')).stdout).toContain('PROFILE_001');
  const defaults = join(root, 'default-environment.json');
  await writeFile(defaults, JSON.stringify({
    _defaults: { defaultSystem: 'pilot', defaultEnv: 'uat' }, pilot: { uat: pilot },
  }));
  expect((await cli('cases', '--config', defaults, '--module', 'employee-form')).stdout).toContain('EXAMPLE_001');

  const output = join(root, 'workbook.xlsx');
  const moduleArgs = ['--system', 'pilot', '--module', 'employee-form'];
  await cli('template', 'init', ...moduleArgs, '--out', output);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(output);
  workbook.getWorksheet('data')!.getCell('C2').value = '009876';
  await workbook.xlsx.writeFile(output);
  const caseArgs = [...moduleArgs, '--config', config, '--data', output, '--case', 'EXAMPLE_001'];
  expect((await cli('validate', ...caseArgs)).stdout).toContain('EXAMPLE_001');

  const profile = info.outputPath('browser-profile');
  const context = await playwright.chromium.launchPersistentContext(profile, { args: ['--remote-debugging-port=0'] });
  try {
    const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
    const target = `${baseURL}/profile/new`;
    const [page] = context.pages();
    await page!.goto(target);
    await page!.getByTestId('note').fill('独立生成适配的原手填内容');
    const attachArgs = ['--url', target, '--cdp', `http://127.0.0.1:${port}`, '--config', config];
    const fillArgs = ['fill', ...attachArgs, '--data', output, '--case', 'EXAMPLE_001'];
    await page!.getByTestId('employee_code').fill('001111');
    await cli(...fillArgs, '--only-empty');
    await expect(page!.getByTestId('employee_code')).toHaveValue('001111');
    const result = await cli(...fillArgs, '--json');
    expect(JSON.parse(result.stdout).runs[0]).toMatchObject({ system: 'pilot', module: 'employee-form', status: 'filled' });
    await expect(page!.getByTestId('employee_code')).toHaveValue('009876');
    await expect(page!.getByTestId('note')).toHaveValue('独立生成适配的原手填内容');
    await expect(page!.locator('[data-pageseed-overlay]')).toContainText('已填 1 项');
    const captured = join(root, 'captured.xlsx');
    await cli('capture', ...attachArgs, '--case', 'CAPTURED_001', '--out', captured);
    const roundTrip = await cli('validate', ...moduleArgs, '--config', config, '--data', captured,
      '--case', 'CAPTURED_001', '--json');
    expect(JSON.parse(roundTrip.stdout).runs[0].data.values).toEqual({ business_code: '009876' });
    await info.attach('scaffold-flow', { body: JSON.stringify({ system, module, result: result.stdout,
      elapsedMs: Math.round(performance.now() - started) }), contentType: 'application/json' });
  } finally {
    await context.close();
  }
});

test('重名和外部目标安全停止，现有代码、工作簿及测试不被覆盖', async ({}, info) => {
  const root = info.outputPath('existing-project');
  await mkdir(root, { recursive: true });
  await scaffold('system', 'pilot', undefined, root);
  const created = await scaffold('module', 'pilot', 'intake', root);
  const moduleReadme = created.files.find(file => file.endsWith('/README.md'))!;
  const current = join(root, moduleReadme);
  const registry = join(root, 'src/systems/scaffolded-registry.ts');
  const before = await readFile(registry, 'utf8');
  await writeFile(current, '用户维护的内容\n');
  await expect(scaffold('module', 'pilot', 'intake', root)).rejects.toThrow('已存在');
  await expect(scaffold('system', '../escape', undefined, root)).rejects.toThrow('小写标识');
  expect(await readFile(current, 'utf8')).toBe('用户维护的内容\n');
  const sentinel = join(root, 'tests/pilot-duplicate.spec.ts');
  await writeFile(sentinel, '现有测试\n');
  await expect(scaffold('module', 'pilot', 'duplicate', root)).rejects.toThrow('已存在');
  expect(await readFile(sentinel, 'utf8')).toBe('现有测试\n');
  expect(await readFile(registry, 'utf8')).toBe(before);
  await scaffold('module', 'pilot', 'an-intake', root);
  const after = await readFile(registry, 'utf8');
  expect(after.match(/modules\/intake\/page\.ts/g)).toHaveLength(1);
  expect(after.indexOf('modules/an-intake/page.ts')).toBeLessThan(after.indexOf('modules/intake/page.ts'));
});

test('脚手架的晚期写入失败可重试，并发新增模块不会丢失注册项', async ({}, info) => {
  const root = info.outputPath('project');
  const external = info.outputPath('outside-project');
  await mkdir(root, { recursive: true });
  await mkdir(external, { recursive: true });
  await scaffold('system', 'pilot', undefined, root);
  await scaffold('module', 'pilot', 'existing', root);

  const registry = join(root, 'src/systems/scaffolded-registry.ts');
  const crlf = (await readFile(registry, 'utf8')).replaceAll('\n', '\r\n');
  await writeFile(registry, crlf);
  await scaffold('system', 'other', undefined, root);
  const data = join(root, 'data/other');
  await symlink(external, data, 'dir');
  await expect(scaffold('module', 'other', 'intake', root)).rejects.toThrow('需要普通项目目录');
  expect(await readFile(registry, 'utf8')).toBe(crlf);
  expect(await readdir(external)).toEqual([]);
  expect(await readdir(join(root, 'src/systems/other/modules'))).toEqual([]);
  expect(await readdir(join(root, 'tests'))).toEqual(['pilot-existing.spec.ts']);
  await unlink(data);

  const concurrent = [['other', 'intake'], ['pilot', 'new-form']] as const;
  const results = await Promise.allSettled(concurrent.map(([system, name]) => scaffold('module', system, name, root)));
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') continue;
    expect((result.reason as Error).message).toContain('另一个脚手架正在更新项目');
    const [system, name] = concurrent[index]!;
    await scaffold('module', system, name, root);
  }
  const after = await readFile(registry, 'utf8');
  for (const [system, name] of [['pilot', 'existing'], ...concurrent]) {
    expect(after.split(`./${system}/modules/${name}/page.ts`)).toHaveLength(2);
  }
  expect((await readdir(join(root, 'src/systems'))).sort()).toEqual(['other', 'pilot', 'scaffolded-registry.ts']);
});
