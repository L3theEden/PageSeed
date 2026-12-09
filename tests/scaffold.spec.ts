import { execFile } from 'node:child_process';
import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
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
  expect(module.instructions[0]).toContain("from './pilot/modules/employee-form/page.ts'");

  const app = join(root, 'src/systems/pilot/modules/employee-form/page.ts');
  const appSource = await readFile(app, 'utf8');
  await writeFile(app, appSource
    .replace('/confirmed-form-route', '/profile/new')
    .replace('Confirmed form title', 'Profile')
    .replace('confirmed-business-code', 'employee_code'));
  const registry = join(root, 'src/systems/registry.ts');
  const registrySource = await readFile(registry, 'utf8');
  expect(registrySource).not.toContain('pilot/modules');
  await writeFile(registry, "import { pageModule as pilotEmployee } from './pilot/modules/employee-form/page.ts';\n" +
    registrySource.replace("  ['demo', new Map", "  ['pilot', new Map([[pilotEmployee.schema.moduleId, pilotEmployee]])],\n  ['demo', new Map"));
  const config = join(root, 'config.json');
  await writeFile(config, JSON.stringify({ pilot: { local: { baseUrl: baseURL, timeZone: 'Asia/Shanghai' } } }));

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
    const result = await cli('fill', ...caseArgs, '--url', target, '--cdp', `http://127.0.0.1:${port}`);
    await expect(page!.getByTestId('employee_code')).toHaveValue('009876');
    await expect(page!.getByTestId('note')).toHaveValue('独立生成适配的原手填内容');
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
  await writeFile(current, '用户维护的内容\n');
  await expect(scaffold('module', 'pilot', 'intake', root)).rejects.toThrow('已存在');
  await expect(scaffold('system', '../escape', undefined, root)).rejects.toThrow('小写标识');
  expect(await readFile(current, 'utf8')).toBe('用户维护的内容\n');
  const sentinel = join(root, 'tests/pilot-duplicate.spec.ts');
  await writeFile(sentinel, '现有测试\n');
  await expect(scaffold('module', 'pilot', 'duplicate', root)).rejects.toThrow('已存在');
  expect(await readFile(sentinel, 'utf8')).toBe('现有测试\n');
});
