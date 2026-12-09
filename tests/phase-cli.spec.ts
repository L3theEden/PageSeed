import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';

const cli = resolve('src/cli.ts');
const config = resolve('config/environments.json');
const profile = resolve('data/profile.xlsx');
const execute = promisify(execFile);

test('runs 组合筛选，按时间降序在匹配后限制数量，保留旧台账格式', async ({}, info) => {
  const cwd = info.outputPath('ledger');
  const cliIn = (...args: string[]) => execute(process.execPath, [cli, ...args], { cwd });
  const row = (minute: string) => `2026-01-01T00-${minute}-00.000Z-00000000-0000-0000-0000-000000000000`;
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

test('标准 CLI 命令将原模板数据迁移到新工作簿再通过校验', async ({}, info) => {
  const cwd = info.outputPath('upgrade');
  await mkdir(cwd, { recursive: true });
  const cliIn = (...args: string[]) => execute(process.execPath, [cli, ...args], { cwd });
  const old = resolve(cwd, 'old.xlsx');
  const upgraded = resolve(cwd, 'new.xlsx');
  const sampleBytes = await readFile(profile);
  await writeFile(old, sampleBytes);
  const result = await cliIn('template', 'upgrade', '--module', 'profile', '--from', 'old.xlsx', '--out', 'new.xlsx');
  expect(JSON.parse(result.stdout)).toMatchObject({ file: upgraded, previousVersion: 1, version: 1 });
  expect((await readFile(old)).equals(sampleBytes)).toBe(true);
  const check = await cliIn('template', 'check', '--module', 'profile', '--data', 'new.xlsx');
  expect(JSON.parse(check.stdout)).toMatchObject({ compatible: true });
  const validated = await cliIn('validate', '--config', config, '--module', 'profile', '--data', 'new.xlsx',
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
