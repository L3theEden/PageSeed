import { execFile } from 'node:child_process';
import { cp, mkdir, readdir, readFile, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import { temporaryProject } from './support/project.ts';
import { scaffold } from '../src/core/scaffold.ts';

const exec = promisify(execFile);
const registryPath = 'src/systems/scaffolded-registry.ts';
const legacyRegistry = `// 由 ps scaffold module 维护，模块通过上方的静态导入显式注册。
import type { PageModule } from '../core/module.ts';

export const scaffoldedModules: readonly (readonly [string, PageModule])[] = [
];
`;

test('脚手架在独立项目中生成可接入的骨架，验证从模板到已有标签页原位填写', async ({ playwright, baseURL }, info) => {
  const root = info.outputPath('temporary-project');
  const cli = await temporaryProject(root);
  const started = performance.now();
  const config = join(root, 'config.json');
  const pilot = { baseUrl: baseURL, timeZone: 'Asia/Shanghai' };
  await writeFile(config, JSON.stringify({ demo: { local: pilot } }));
  await cp('data/demo/profile.xlsx', join(root, 'data/demo/profile.xlsx'));
  expect((await cli('cases', '--config', config, '--module', 'profile')).stdout).toContain('PROFILE_001');

  const system = JSON.parse((await cli('scaffold', 'system', 'pilot')).stdout.trim());
  expect(system.files).toEqual(['src/systems/pilot/AGENTS.md', 'src/systems/pilot/README.md']);

  const module = JSON.parse((await cli('scaffold', 'module', 'pilot', 'employee-form')).stdout.trim());
  expect(module.files).toContain('tests/pilot-employee-form.spec.ts');
  expect(module.files).toContain('data/pilot/employee-form.xlsx');
  expect(module.files).toContain('src/systems/scaffolded-registry.ts');

  const app = join(root, 'src/systems/pilot/modules/employee-form/page.ts');
  const appSource = await readFile(app, 'utf8');
  expect(appSource).toContain("from '../../../../core/index.ts'");
  expect(appSource).toContain('fieldLocator: (page, field, _lineNo, _detail)');
  expect(await readFile(join(root, 'src/systems/pilot/modules/employee-form/schema.ts'), 'utf8')).toContain(
    "import { defineWorkbookSchema } from '../../../../core/index.ts'",
  );
  expect(await readFile(join(root, 'tests/pilot-employee-form.spec.ts'), 'utf8')).toContain(
    "import { loadWorkbook, selectCase } from '../src/core/index.ts'",
  );
  const moduleForRoute = (route: string) => appSource
    .replace('/confirmed-form-route/employee-form', route)
    .replace('Confirmed form title', 'Profile')
    .replace('confirmed-business-code', 'employee_code');
  await writeFile(app, moduleForRoute('/profile/new'));
  const registry = await readFile(join(root, 'src/systems/scaffolded-registry.ts'), 'utf8');
  expect(registry).toContain("from './pilot/modules/employee-form/page.ts'");
  await writeFile(config, JSON.stringify({
    pilot: { local: pilot },
    demo: { local: { baseUrl: 'http://demo.example.invalid', timeZone: 'Asia/Shanghai' } },
  }));
  await expect(cli('cases', '--config', config, '--module', 'employee-form'))
    .rejects.toMatchObject({ stderr: expect.stringMatching(/--system.*demo、pilot/) });
  expect((await cli('cases', '--config', config, '--system', 'demo', '--module', 'profile')).stdout).toContain('PROFILE_001');
  const defaults = join(root, 'default-environment.json');
  await writeFile(defaults, JSON.stringify({ _defaults: { defaultSystem: 'absent' }, demo: { local: pilot } }));
  await expect(cli('fill', '--config', defaults, '--module', 'profile', '--case', 'PROFILE_001'))
    .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('未注册的系统 absent') });
  expect((await cli('cases', '--system', 'demo', '--config', defaults, '--module', 'profile')).stdout).toContain('PROFILE_001');
  await expect(stat(join(root, 'output/runs'))).rejects.toMatchObject({ code: 'ENOENT' });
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

    const hashRoute = '/profile/new#/profile/new';
    const hashUrl = `${baseURL}${hashRoute}`;
    await writeFile(app, moduleForRoute(hashRoute));
    await page!.goto(hashUrl);
    await page!.getByTestId('employee_code').fill('002222');
    const hashAttach = ['--url', hashUrl, '--cdp', `http://127.0.0.1:${port}`, '--config', config];
    const hashFill = await cli('fill', ...hashAttach, '--case', 'EXAMPLE_001', '--data', output, '--json');
    expect(JSON.parse(hashFill.stdout).runs[0]).toMatchObject({ system: 'pilot', module: 'employee-form', status: 'filled' });
    await expect(page!.getByTestId('employee_code')).toHaveValue('009876');
    await expect(page!.getByTestId('note')).toHaveValue('独立生成适配的原手填内容');
    const hashCaptured = join(root, 'hash-captured.xlsx');
    await cli('capture', ...hashAttach, '--case', 'CAPTURED_HASH', '--out', hashCaptured);
    const hashRoundTrip = await cli('validate', ...moduleArgs, '--config', config, '--data', hashCaptured,
      '--case', 'CAPTURED_HASH', '--json');
    expect(JSON.parse(hashRoundTrip.stdout).runs[0].data.values).toEqual({ business_code: '009876' });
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

test('独立项目生成场景与测试，替换已注册模块名后可离线预览', async ({}, info) => {
  const root = info.outputPath('project');
  const cli = await temporaryProject(root);
  await cli('scaffold', 'system', 'pilot');
  await cli('scaffold', 'module', 'pilot', 'intake');
  const generated = JSON.parse((await cli('scaffold', 'scenario', 'pilot', 'intake-flow')).stdout);
  const scenarioFile = 'src/systems/pilot/scenarios/intake-flow.ts';
  const testFile = 'tests/pilot-scenario-intake-flow.spec.ts';
  expect(generated.files).toEqual(expect.arrayContaining([scenarioFile, testFile, registryPath]));
  expect(generated.files).toHaveLength(3);
  const source = await readFile(join(root, scenarioFile), 'utf8');
  expect(source).toContain("import type { Scenario } from '../../../core/index.ts'");
  expect(source).toContain('export const scenario: Scenario');
  expect(source).toContain("module: '<first-module>'");
  expect(source).toContain("ctx.caseId ?? 'EXAMPLE_001'");
  expect(source).toContain('overrides: ctx.overrides');
  expect(source).toContain('params: ctx.params');
  expect(source).toContain("if (first.exitCode || ctx.dryRun || ctx.mode === 'fill') return first.exitCode;");
  const testSource = await readFile(join(root, testFile), 'utf8');
  expect(testSource).toContain('PAGESEED_PILOT_TEST_URL');
  expect(testSource).toContain('test.skip(');
  expect(testSource).toContain('src/systems/pilot/scenarios/intake-flow.ts');
  const registry = await readFile(join(root, registryPath), 'utf8');
  expect(registry).toContain("from './pilot/modules/intake/page.ts'");
  expect(registry).toContain("from './pilot/scenarios/intake-flow.ts'");
  expect((await cli('--help')).stdout).toContain('scaffold scenario <系统> <场景>');
  expect(JSON.parse((await cli('list', '--json', '--system', 'pilot')).stdout)).toMatchObject([
    { system: 'pilot', modules: [{ id: 'intake' }], scenarios: ['intake-flow'] },
  ]);

  await writeFile(join(root, scenarioFile), source.replace("module: '<first-module>'", "module: 'intake'"));
  const config = join(root, 'environment.json');
  await writeFile(config, JSON.stringify({ pilot: { local: { baseUrl: 'http://127.0.0.1:1', timeZone: 'UTC' } } }));
  for (const mode of ['seed', 'fill']) {
    const { stdout } = await cli(mode, '--system', 'pilot', '--scenario', 'intake-flow', '--config', config,
      '--dry-run', '--json', '--set', 'business_code=008889');
    expect(JSON.parse(stdout)).toMatchObject({
      scenario: 'intake-flow', exitCode: 0, steps: [{
        module: 'intake', requestedCase: 'EXAMPLE_001', status: 'planned', effectiveData: { values: { business_code: '008889' } },
      }],
    });
  }
  await exec(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit'], { cwd: root, timeout: 10_000 });
});

test('仅注册场景的系统可列表，旧注册表可升级并保留已有内容', async ({}, info) => {
  const root = info.outputPath('project');
  const cli = await temporaryProject(root);
  const registry = join(root, registryPath);
  await writeFile(registry, legacyRegistry);
  await cli('scaffold', 'system', 'pilot');
  await expect(cli('scaffold', 'scenario', 'missing', 'workflow'))
    .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('系统 missing 尚未创建') });
  await expect(cli('scaffold', 'scenario', 'pilot', '../escape'))
    .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('小写标识') });
  await expect(cli('scaffold', 'scenario', 'pilot'))
    .rejects.toMatchObject({ code: 1 });
  expect(await readFile(registry, 'utf8')).toBe(legacyRegistry);
  await cli('scaffold', 'scenario', 'pilot', 'workflow');
  const registered = await readFile(registry, 'utf8');
  expect(registered).toContain('export const scaffoldedModules');
  expect(registered).toContain('export const scaffoldedScenarios');
  expect(JSON.parse((await cli('list', '--json', '--system', 'pilot')).stdout)).toEqual([
    { system: 'pilot', environments: [], modules: [], scenarios: ['workflow'] },
  ]);
  const { stdout } = await cli('list', '--system', 'pilot');
  expect(stdout).toMatch(/pilot[^\n]*workflow/);
  await expect(cli('scaffold', 'scenario', 'pilot', 'workflow'))
    .rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/已存在|已注册/) });
  await expect(cli('scaffold', 'scenario', 'demo', 'profile-delivery'))
    .rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/重复注册|已注册|已存在/) });
  expect(await readFile(registry, 'utf8')).toBe(registered);

  const edited = `${registered}export const userOwned = true;\n`;
  await writeFile(registry, edited);
  await expect(cli('scaffold', 'scenario', 'pilot', 'new-workflow'))
    .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('含有非脚手架生成的内容') });
  expect(await readFile(registry, 'utf8')).toBe(edited);
  await expect(stat(join(root, 'src/systems/pilot/scenarios/new-workflow.ts'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(join(root, 'tests/pilot-scenario-new-workflow.spec.ts'))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('场景晚期写入可回滚，模块与场景共享注册锁并保留并发条目', async ({}, info) => {
  const root = info.outputPath('project');
  const external = info.outputPath('outside-project');
  await mkdir(root, { recursive: true });
  await mkdir(external, { recursive: true });
  await scaffold('system', 'pilot', undefined, root);
  const registry = join(root, registryPath);
  const baseline = legacyRegistry.replaceAll('\n', '\r\n');
  await writeFile(registry, baseline);

  const lock = `${registry}.lock`;
  await writeFile(lock, 'owner', { flag: 'wx' });
  const concurrent = [['module', 'intake'], ['scenario', 'z-flow']] as const;
  for (const [kind, name] of concurrent) {
    await expect(scaffold(kind, 'pilot', name, root)).rejects.toThrow('另一个脚手架正在更新项目');
  }
  expect(await readFile(lock, 'utf8')).toBe('owner');
  await unlink(lock);

  const tests = join(root, 'tests');
  await symlink(external, tests, 'dir');
  await expect(scaffold('scenario', 'pilot', 'z-flow', root)).rejects.toThrow('需要普通项目目录');
  expect(await readFile(registry, 'utf8')).toBe(baseline);
  expect(await readdir(external)).toEqual([]);
  expect(await readdir(join(root, 'src/systems/pilot/scenarios'))).toEqual([]);
  expect((await readdir(join(root, 'src/systems'))).sort()).toEqual(['pilot', 'scaffolded-registry.ts']);
  await unlink(tests);

  const additions = await Promise.allSettled(concurrent.map(([kind, name]) => scaffold(kind, 'pilot', name, root)));
  for (const [index, result] of additions.entries()) {
    if (result.status === 'fulfilled') continue;
    expect((result.reason as Error).message).toContain('另一个脚手架正在更新项目');
    const [kind, name] = concurrent[index]!;
    await scaffold(kind, 'pilot', name, root);
  }
  await scaffold('scenario', 'pilot', 'a-flow', root);
  const merged = await readFile(registry, 'utf8');
  expect(merged.split("./pilot/modules/intake/page.ts")).toHaveLength(2);
  expect(merged.split("./pilot/scenarios/z-flow.ts")).toHaveLength(2);
  expect(merged.split("./pilot/scenarios/a-flow.ts")).toHaveLength(2);
  expect(merged.indexOf('scenarios/a-flow.ts')).toBeLessThan(merged.indexOf('scenarios/z-flow.ts'));
  expect((await readdir(tests)).sort()).toEqual(['pilot-intake.spec.ts', 'pilot-scenario-a-flow.spec.ts', 'pilot-scenario-z-flow.spec.ts']);
  expect((await readdir(join(root, 'src/systems'))).sort()).toEqual(['pilot', 'scaffolded-registry.ts']);
});

test('A01 无默认表的旧模块允许显式 --data，多系统无默认项时不导航', async ({}, info) => {
  const root = info.outputPath('legacy-data');
  const cli = await temporaryProject(root);
  await cli('scaffold', 'system', 'pilot');
  await cli('scaffold', 'module', 'pilot', 'manual');
  const settings = join(root, 'config/environments.json');
  const local = { baseUrl: 'http://127.0.0.1:1', timeZone: 'UTC' };
  await writeFile(settings, JSON.stringify({ pilot: { local }, demo: { local } }));
  const [system] = JSON.parse((await cli('list', '--system', 'pilot', '--json')).stdout);
  const [{ dataFile }] = system.modules;
  expect(dataFile).toBe('data/pilot/manual.xlsx');
  const file = join(root, 'src/systems/pilot/modules/manual/page.ts');
  await writeFile(file, (await readFile(file, 'utf8')).replace(`dataFile: '${dataFile}',`, ''));
  const args = ['--module', 'manual', '--case', 'EXAMPLE_001'];
  await expect(cli('fill', ...args, '--data', dataFile)).rejects.toMatchObject({ stderr: expect.stringContaining('--system') });
  await expect(cli('fill', ...args, '--system', 'pilot')).rejects.toMatchObject({ stderr: expect.stringContaining('--data') });
  expect((await cli('fill', ...args, '--system', 'pilot', '--data', dataFile, '--dry-run')).stdout).toContain('EXAMPLE_001');
  await expect(stat(join(root, 'output/runs'))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('A17 两个同路径样板独立接入，稀疏明细按行补空、只读复采，歧义和重复行零写入', async ({ playwright, baseURL }, info) => {
  test.setTimeout(60_000);
  const root = info.outputPath('scaffold-demo');
  const cli = await temporaryProject(root);
  const engine = ['src/cli.ts', 'src/cli/target.ts', 'src/core/workbook.ts', 'src/core/session-lifecycle.ts'];
  const sources = () => Promise.all(engine.map(path => readFile(join(root, path), 'utf8')));
  const original = await sources();
  await cli('scaffold', 'system', 'pilot');
  const config = join(root, 'config/environments.json');
  await writeFile(config, JSON.stringify({ pilot: { local: { baseUrl: baseURL, timeZone: 'UTC' } } }));
  for (const tab of ['detail', 'summary']) {
    await cli('scaffold', 'module', 'pilot', tab);
    const file = join(root, 'src/systems/pilot/modules', tab, 'page.ts');
    const source = await readFile(file, 'utf8');
    await writeFile(file, source.replace('/confirmed-form-route/' + tab, '/profile/new')
      .replace('urlPatterns: [route],', "urlPatterns: [route], urlQuery: { tab: '" + tab + "' },")
      .replace('new URL(route,', "new URL(route + '?tab=" + tab + "',"));
    const relative = 'data/pilot/' + tab + '.xlsx';
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(join(root, relative));
    const lines = workbook.getWorksheet('lines')!;
    expect(lines.getRow(1).values).toEqual([, 'case_id', 'line_no', 'enabled', 'line_value']);
    lines.getRow(2).values = ['EXAMPLE_001', 2, true, 'keep-existing'];
    lines.getRow(3).values = ['EXAMPLE_001', 7, true, tab + '-007'];
    await workbook.xlsx.writeFile(join(root, relative));
    const args = ['--system', 'pilot', '--module', tab];
    expect(JSON.parse((await cli('template', 'check', ...args, '--data', relative)).stdout).compatible).toBe(true);
    expect(JSON.parse((await cli('cases', ...args, '--json')).stdout)[0].details.lines).toHaveLength(2);
    await expect(cli('seed', ...args, '--case', 'EXAMPLE_001', '--dry-run', '--json'))
      .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('未注册独立 Seed') });
  }
  const [listed] = JSON.parse((await cli('list', '--system', 'pilot', '--json')).stdout);
  expect(listed.modules.map((m: { id: string }) => m.id)).toEqual(['detail', 'summary']);
  for (const module of listed.modules) expect(module).toMatchObject({ templateVersion: 1, seed: false,
    capabilities: { details: ['lines'], urlQuery: true, readValues: true, fill: true, prepareSeed: false } });
  await cli('scaffold', 'scenario', 'pilot', 'review');
  const scenario = join(root, 'src/systems/pilot/scenarios/review.ts');
  await writeFile(scenario, (await readFile(scenario, 'utf8')).replace('<first-module>', 'detail'));
  await exec(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit'], { cwd: root, timeout: 15_000 });
  expect(await sources()).toEqual(original);
  await expect(stat(join(root, 'output/runs'))).rejects.toMatchObject({ code: 'ENOENT' });
  const profile = info.outputPath('profile');
  const context = await playwright.chromium.launchPersistentContext(profile, { args: ['--remote-debugging-port=0'] });
  try {
    const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
    const page = context.pages()[0]!;
    let writes = 0;
    let navigations = 0;
    page.on('request', request => { if (request.method() !== 'GET') writes++; });
    for (const tab of ['detail', 'summary']) {
      const target = baseURL + '/profile/new?tab=' + tab;
      await page.goto(target);
      await page.setContent(`<h1>Confirmed form title</h1><form>
        <input data-testid="confirmed-business-code">
        <div data-testid="confirmed-line" data-line-no="7"><input data-testid="confirmed-line-value"></div>
        <div data-testid="confirmed-line" data-line-no="2"><input data-testid="confirmed-line-value" value="manual"></div>
        <span role="alert">本地测试提示</span>
        <output id="changes">0</output></form>
        <script>document.addEventListener('input', () => { document.getElementById('changes').textContent++; });</script>`);
      const args = ['--url', target, '--cdp', 'http://127.0.0.1:' + port];
      const countNavigation = () => { navigations++; };
      page.on('framenavigated', countNavigation);
      const fields = ['--case', 'EXAMPLE_001', '--only-empty', '--json'];
      await expect(cli('fill', ...args, ...fields, '--module', tab === 'detail' ? 'summary' : 'detail'))
        .rejects.toMatchObject({ code: 1 });
      const first = page.getByTestId('confirmed-line').first();
      await first.evaluate(element => element.setAttribute('data-line-no', '2'));
      await expect(cli('fill', ...args, ...fields)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('line_no') });
      await expect(page.locator('#changes')).toHaveText('0');
      await first.evaluate(element => element.setAttribute('data-line-no', '7'));
      const result = JSON.parse((await cli('fill', ...args, ...fields)).stdout);
      expect(result.runs[0]).toMatchObject({ module: tab, status: 'filled' });
      const steps = result.runs[0].steps;
      expect(steps.filter((s: { field?: unknown }) => s.field).map((s: { field: unknown }) => s.field)).toEqual([
        { field: 'business_code', stage: 'started' }, { field: 'business_code', stage: 'verified' },
        { detail: 'lines', lineNo: 7, field: 'line_value', stage: 'started' },
        { detail: 'lines', lineNo: 7, field: 'line_value', stage: 'verified' },
      ]);
      expect(steps).toContainEqual(expect.objectContaining({ step: '页面告警', detail: '本地测试提示' }));
      await expect(page.getByTestId('confirmed-line')).toHaveCount(2);
      await expect(first.locator('input')).toHaveValue(tab + '-007');
      await expect(page.getByTestId('confirmed-line').last().locator('input')).toHaveValue('manual');
      await expect(page.locator('#changes')).toHaveText('2');
      const output = join(root, tab + '-captured.xlsx');
      await page.getByTestId('confirmed-business-code').evaluate((el: HTMLInputElement) => { el.readOnly = true; });
      await cli('capture', ...args, '--case', 'ROUNDTRIP', '--out', output);
      const checked = await cli('validate', '--system', 'pilot', '--module', tab, '--data', output, '--case', 'ROUNDTRIP', '--json');
      const data = JSON.parse(checked.stdout).runs[0].data;
      expect(data.values).toEqual({ business_code: '001234' });
      expect(data.details.lines).toMatchObject([
        { lineNo: 2, values: { line_value: 'manual' } }, { lineNo: 7, values: { line_value: tab + '-007' } },
      ]);
      await expect(page.locator('#changes')).toHaveText('2');
      page.off('framenavigated', countNavigation);
    }
    expect({ navigations, writes }).toEqual({ navigations: 0, writes: 0 });
    await info.attach('scaffold-roundtrip', { contentType: 'application/json',
      body: JSON.stringify({ modules: 2, lineNos: [2, 7], navigations, nonGetRequests: writes }) });
  } finally {
    await context.close();
  }
});
