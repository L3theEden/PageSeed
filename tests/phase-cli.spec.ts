import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { listRuns } from '../src/core/ledger.ts';
import type { ScenarioReport } from '../src/core/scenario.ts';

const cli = resolve('src/cli.ts');
const config = resolve('config/environments.json');
const profile = resolve('data/demo/profile.xlsx');
const execute = promisify(execFile);
const runIdAt = (minute: string) => `2026-01-01T00-${minute}-00.000Z-00000000-0000-0000-0000-000000000000`;

test('runs 组合筛选，按时间降序在匹配后限制数量，保留旧台账格式', async ({}, info) => {
  const cwd = info.outputPath('ledger');
  const cliIn = (...args: string[]) => execute(process.execPath, [cli, ...args], { cwd });
  const row = runIdAt;
  const entries = [
    { runId: row('05'), system: 'demo', module: 'profile', status: 'created', requestedCase: 'A' },
    { runId: row('04'), system: 'pilot', module: 'profile', status: 'unknown', requestedCase: 'B' },
    { runId: row('03'), system: 'demo', module: 'order', status: 'unknown', requestedCase: 'C' },
    { runId: row('02'), system: 'demo', module: 'profile', status: 'unknown', requestedCase: 'D',
      data: { caseName: '待核对' }, outcome: { lookup: 'ref-1' } },
    { runId: row('01'), system: 'demo', module: 'profile', status: 'unknown', requestedCase: 'E' },
  ];
  for (const entry of entries) {
    const dir = resolve(cwd, 'output/runs', entry.runId);
    await mkdir(dir, { recursive: true });
    await writeFile(resolve(dir, 'run.json'), JSON.stringify(entry));
  }
  await mkdir(resolve(cwd, 'output/runs', row('06')));
  const parsed = async (...args: string[]) => JSON.parse((await cliIn('runs', '--json', ...args)).stdout);
  expect(await parsed()).toMatchObject([
    { runId: row('06'), status: '记录不可读' },
    ...entries.map(({ runId, status }) => ({ runId, status })),
  ]);
  expect(await parsed('--system', 'demo', '--module', 'profile', '--status', 'unknown', '--limit', '1')).toEqual([
    { runId: row('02'), status: 'unknown', module: 'profile', caseId: 'D', caseName: '待核对', lookup: 'ref-1' },
  ]);
  const human = await cliIn('runs', '--system', 'pilot', '--module', 'profile', '--status', 'unknown');
  expect(human.stdout).toContain(row('04'));
  expect(human.stdout).not.toContain(row('02'));
  await expect(cliIn('runs', '--limit', '1.5')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('正整数') });
});

test('实际档案与配送场景写入两步台账，可按场景名或运行 ID 检索', async ({ baseURL, request }, info) => {
  const cwd = info.outputPath('live-scenario');
  const settings = resolve(cwd, 'environments.json');
  await mkdir(resolve(cwd, 'data/demo'), { recursive: true });
  await Promise.all([
    copyFile(profile, resolve(cwd, 'data/demo/profile.xlsx')),
    copyFile('data/demo/delivery.xlsx', resolve(cwd, 'data/demo/delivery.xlsx')),
    writeFile(settings, JSON.stringify({ demo: { local: { baseUrl: baseURL, timeZone: 'Asia/Shanghai' } } })),
  ]);
  const cliIn = (...args: string[]) => execute(process.execPath, [cli, ...args], { cwd, timeout: 20_000 });
  const name = 'profile-delivery';
  const { stdout } = await cliIn('seed', '--system', 'demo', '--env', 'local', '--config', settings,
    '--scenario', name, '--json');
  const report = JSON.parse(stdout) as ScenarioReport;
  expect(report).toMatchObject({ scenario: name, scenarioRunId: expect.any(String), exitCode: 0 });
  expect(report.steps.map(step => [step.module, step.status])).toEqual([['profile', 'created'], ['delivery', 'created']]);
  const rows = [];
  for (const [index, step] of report.steps.entries()) {
    const file = resolve(cwd, 'output/runs', step.runId, 'run.json');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(step);
    expect(step.scenario).toEqual({ name, runId: report.scenarioRunId, stepIndex: index + 1 });
    if (step.outcome?.status !== 'created') throw new Error('场景步骤缺少业务读回');
    rows.push({ runId: step.runId, status: step.status, module: step.module, businessId: step.outcome.businessId,
      scenario: name, scenarioRunId: report.scenarioRunId, stepIndex: index + 1 });
  }
  const [profileRow, deliveryRow] = rows;
  const delivery = await request.get(`/api/deliveries/${deliveryRow!.businessId}`);
  expect(delivery.ok()).toBe(true);
  expect(await delivery.json()).toMatchObject({ profile_id: profileRow!.businessId, status: 'SCHEDULED' });

  const parsed = async (...args: string[]) => JSON.parse((await cliIn('runs', '--json', ...args)).stdout);
  expect(await parsed('--scenario', name)).toMatchObject([...rows].sort((a, b) => b.runId.localeCompare(a.runId)));
  expect(await parsed('--scenario-run', report.scenarioRunId)).toMatchObject(rows);
  expect(await parsed('--scenario-run', report.scenarioRunId, '--status', 'created', '--limit', '1')).toMatchObject(rows.slice(0, 1));
  const { stdout: table } = await cliIn('runs', '--scenario-run', report.scenarioRunId);
  expect(table).toContain('场景');
  expect(table).toContain(`${name}#1`);
  expect(table).toContain(`${name}#2`);
  expect(table.indexOf(`${name}#1`)).toBeLessThan(table.indexOf(`${name}#2`));
});

test('场景台账先按步骤和运行 ID 排序再截断，筛选跳过不可读或无合法场景元数据的记录', async ({}, info) => {
  const cwd = info.outputPath('scenario-ledger');
  const cliIn = (...args: string[]) => execute(process.execPath, [cli, ...args], { cwd });
  const name = 'workflow';
  const chainId = runIdAt('00');
  const otherChain = runIdAt('11');
  const scenario = (stepIndex: number, runId = chainId, scenarioName = name) => ({ name: scenarioName, runId, stepIndex });
  const fixtures = [
    { runId: runIdAt('08'), status: 'created', scenario: scenario(2) },
    { runId: runIdAt('07'), status: 'created', scenario: scenario(1, otherChain) },
    { runId: runIdAt('06'), status: 'created', scenario: scenario(1, chainId, 'different-workflow') },
    { runId: runIdAt('05'), status: 'failed', scenario: scenario(1) },
    { runId: runIdAt('04'), status: 'created', scenario: scenario(0) },
    { runId: runIdAt('03'), status: 'created', scenario: scenario(1) },
    { runId: runIdAt('02'), status: 'unknown', scenario: scenario(3) },
    { runId: runIdAt('01'), status: 'created', scenario: scenario(1, 'invalid') },
    { runId: runIdAt('00'), status: 'filled' },
  ];
  for (const entry of fixtures) {
    const dir = resolve(cwd, 'output/runs', entry.runId);
    await mkdir(dir, { recursive: true });
    await writeFile(resolve(dir, 'run.json'), JSON.stringify({ system: 'demo', module: 'profile', requestedCase: 'case', ...entry }));
  }
  const unreadableId = runIdAt('09');
  const unreadable = resolve(cwd, 'output/runs', unreadableId);
  await mkdir(unreadable, { recursive: true });
  await writeFile(resolve(unreadable, 'run.json'), '{');

  const parsed = async (...args: string[]) => JSON.parse((await cliIn('runs', '--json', ...args)).stdout) as
    Awaited<ReturnType<typeof listRuns>>;
  const ids = (rows: Awaited<ReturnType<typeof listRuns>>) => rows.map(row => row.runId);
  expect(ids(await parsed('--scenario', name))).toEqual(['08', '07', '05', '03', '02'].map(runIdAt));
  expect(ids(await parsed('--scenario', name, '--scenario-run', chainId))).toEqual(['03', '05', '08', '02'].map(runIdAt));
  expect(ids(await parsed('--scenario', name, '--scenario-run', chainId, '--status', 'created', '--limit', '1'))).toEqual([runIdAt('03')]);
  expect(ids(await parsed('--scenario-run', otherChain))).toEqual([runIdAt('07')]);
  expect(await parsed('--status', '记录不可读')).toEqual([{ runId: unreadableId, status: '记录不可读' }]);
  expect(await parsed('--status', '记录不可读', '--scenario', name)).toEqual([]);
  expect(await parsed('--status', '记录不可读', '--scenario-run', chainId)).toEqual([]);
  const unfiltered = await parsed();
  for (const minute of ['00', '01', '04']) {
    const entry = unfiltered.find(row => row.runId === runIdAt(minute));
    expect(entry).toEqual({ runId: runIdAt(minute), status: minute === '00' ? 'filled' : 'created', module: 'profile', caseId: 'case' });
  }
});

test('场景台账拒绝空筛选值和无效场景运行 ID', async ({}, info) => {
  const cwd = info.outputPath('invalid-scenario-filters');
  await mkdir(cwd, { recursive: true });
  const cliIn = (...args: string[]) => execute(process.execPath, [cli, 'runs', ...args], { cwd });
  await expect(cliIn('--scenario', '')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('--scenario 不能为空') });
  await expect(cliIn('--scenario', '  ')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('--scenario 不能为空') });
  await expect(cliIn('--scenario-run', '  ')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('--scenario-run 不能为空') });
  await expect(cliIn('--scenario-run', 'invalid')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('--scenario-run 格式无效') });
  await expect(listRuns({ scenario: '  ' })).rejects.toThrow('--scenario 不能为空');
  await expect(listRuns({ scenarioRunId: 'invalid' })).rejects.toThrow('--scenario-run 格式无效');
});

test('标准 CLI 命令将原模板数据迁移到新工作簿再通过校验', async ({}, info) => {
  const cwd = info.outputPath('upgrade');
  await mkdir(cwd, { recursive: true });
  const cliIn = (...args: string[]) => execute(process.execPath, [cli, ...args], { cwd });
  const old = resolve(cwd, 'old.xlsx');
  const upgraded = resolve(cwd, 'new.xlsx');
  const sampleBytes = await readFile(profile);
  await writeFile(old, sampleBytes);
  const result = await cliIn('template', 'upgrade', '--system', 'demo', '--module', 'profile', '--from', 'old.xlsx', '--out', 'new.xlsx');
  expect(JSON.parse(result.stdout)).toMatchObject({ file: upgraded, previousVersion: 1, version: 1 });
  expect((await readFile(old)).equals(sampleBytes)).toBe(true);
  const check = await cliIn('template', 'check', '--system', 'demo', '--module', 'profile', '--data', 'new.xlsx');
  expect(JSON.parse(check.stdout)).toMatchObject({ compatible: true });
  const validated = await cliIn('validate', '--system', 'demo', '--config', config, '--module', 'profile', '--data', 'new.xlsx',
    '--case', 'PROFILE_002', '--json');
  expect(JSON.parse(validated.stdout)).toMatchObject({
    exitCode: 0, runs: [{ status: 'valid', data: { values: { employee_code: '000528' } } }],
  });
});

test('env init 输出可合并的本机片段，保持已有配置原样', async ({}, info) => {
  const cwd = info.outputPath('local');
  const file = resolve(cwd, 'config/environments.local.json');
  const original = '{ "_defaults": { "blockedOrigins": ["https://blocked.example.invalid"] } }';
  await mkdir(resolve(cwd, 'config'), { recursive: true });
  await writeFile(file, original);
  const init = (url: string) => execute(process.execPath, [
    cli, 'env', 'init', '--system', 'pilot', '--env', 'uat', '--base-url', url, '--port', '9444',
  ], { cwd });
  const result = await init('https://forms.example.invalid/app/');
  expect(JSON.parse(result.stdout)).toEqual({ pilot: { uat: {
    baseUrl: 'https://forms.example.invalid/app/', timeZone: 'Asia/Shanghai', cdpUrl: 'http://127.0.0.1:9444',
  } } });
  expect(result.stderr).toContain('ps doctor --system pilot --env uat');
  expect(await readFile(file, 'utf8')).toBe(original);
  await expect(init('https://forms.example.invalid/app/?session=example')).rejects
    .toMatchObject({ code: 1, stderr: expect.stringContaining('查询参数') });
});
