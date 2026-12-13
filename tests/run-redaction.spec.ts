import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';

const exec = promisify(execFile);
const cliEntry = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const orderBook = fileURLToPath(new URL('../data/demo/order.xlsx', import.meta.url));
const profileBook = fileURLToPath(new URL('../data/demo/profile.xlsx', import.meta.url));
const runModule = new URL('../src/core/run.ts', import.meta.url).href;
const profileModule = new URL('../src/systems/demo/modules/profile/page.ts', import.meta.url).href;

async function node(cwd: string, ...args: string[]) {
  try {
    return { code: 0, ...await exec(process.execPath, args, { cwd }) };
  } catch (error) {
    const result = error as { code?: number; stdout: string; stderr: string };
    if (typeof result.code !== 'number') throw error;
    return { code: result.code, stdout: result.stdout, stderr: result.stderr };
  }
}

function cli(cwd: string, ...args: string[]) {
  return node(cwd, cliEntry, ...args);
}

test('敏感值仅进入页面和业务记录，预览、运行记录和分享包保留掩码', async ({ baseURL, request }, info) => {
  const cwd = info.outputPath('workspace');
  await mkdir(cwd, { recursive: true });
  const config = join(cwd, 'config.json');
  await writeFile(config, JSON.stringify({ demo: { local: { baseUrl: baseURL, timeZone: 'Asia/Shanghai' } } }));
  const marker = `合成隐私样例 ${randomUUID()} / &`;
  const args = ['--system', 'demo', '--module', 'order', '--case', 'ORDER_001', '--config', config, '--data', orderBook, '--set', `instructions=${marker}`];
  const preview = await cli(cwd, 'validate', ...args);
  expect(preview.code, preview.stderr).toBe(0);
  expect(preview.stdout).toContain('[已脱敏]');
  expect(preview.stdout + preview.stderr).not.toContain(marker);
  await expect(stat(join(cwd, 'output/runs'))).rejects.toMatchObject({ code: 'ENOENT' });

  const seeded = await cli(cwd, 'seed', ...args);
  expect(seeded.code).toBe(0);
  expect(seeded.stdout + seeded.stderr).not.toContain(marker);
  const root = join(cwd, 'output/runs');
  const [id] = await readdir(root);
  expect(id).toBeTruthy();
  const stored = await readFile(join(root, id!, 'run.json'), 'utf8');
  expect(stored).not.toContain(marker);
  const record = JSON.parse(stored);
  expect(record).toMatchObject({ status: 'created', redaction: { applied: true, sensitive: true },
    data: { values: { instructions: '[已脱敏]' } }, evidence: [],
    outcome: { evidence: { record: { instructions: '[已脱敏]' } } },
  });
  const lookup = await request.get(`/api/orders/${record.outcome.businessId}`);
  expect(lookup.ok()).toBe(true);
  expect(await lookup.json()).toMatchObject({ id: record.outcome.businessId, instructions: marker, status: 'REQUESTED' });
  expect(await readdir(join(root, id!))).toEqual(['run.json']);

  const inspected = await cli(cwd, 'inspect', id!);
  expect(inspected.code).toBe(0);
  expect(inspected.stdout + inspected.stderr).not.toContain(marker);
  expect(JSON.parse(inspected.stdout).outcome.businessId).toBe(record.outcome.businessId);
  const refused = await cli(cwd, 'export-bundle', id!, '--include-screenshot');
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain('敏感运行禁用截图');

  const exported = await cli(cwd, 'export-bundle', id!);
  expect(exported.code, exported.stderr).toBe(0);
  const { path } = JSON.parse(exported.stdout);
  const names = (await exec('/usr/bin/unzip', ['-Z1', path])).stdout.trim().split('\n').sort();
  expect(names).toEqual(['REVIEW.txt', 'run.json']);
  const { stdout: bundleRecord } = await exec('/usr/bin/unzip', ['-p', path, 'run.json']);
  expect(bundleRecord).not.toContain(marker);
  expect(bundleRecord).not.toContain(orderBook);
  expect(bundleRecord).not.toContain(baseURL!);
  expect(stored).not.toContain(orderBook);
  expect(stored).not.toContain(baseURL!);
  expect(JSON.parse(bundleRecord)).toMatchObject({ evidence: [], outcome: { evidence: { record: { instructions: '[已脱敏]' } } } });
  await info.attach('run-export-evidence', { body: JSON.stringify({ runId: id, businessId: record.outcome.businessId, names }), contentType: 'application/json' });
});

test('结果未知退出 2 并留存查询线索，清理仅删除已收口的旧记录', async ({ baseURL }, info) => {
  const cwd = info.outputPath('workspace');
  await mkdir(cwd, { recursive: true });
  const query = new URL('/api/profiles?correlation_ref=controlled-unknown', baseURL).href;
  const result = await node(cwd, '--input-type=module', '-e', `
    const { run } = await import(process.argv[1]);
    const { profileModule } = await import(process.argv[2]);
    let calls = 0;
    const result = await run({
      mode: 'seed', system: 'demo', environmentName: 'isolated',
      environment: { baseUrl: process.argv[3], timeZone: 'Asia/Shanghai', manualLogin: false },
      module: { ...profileModule, async seed() {
        calls++;
        return { status: 'unknown', reason: '测试保存回执丢失', lookup: process.argv[5] };
      } },
      caseId: 'PROFILE_001', dataFile: process.argv[4]
    });
    console.log('controlled calls=' + calls);
    process.exitCode = result.exitCode;
  `, runModule, profileModule, baseURL!, profileBook, query);

  expect(result.code, result.stderr).toBe(2);
  expect(result.stdout).toContain('controlled calls=1');
  expect(result.stderr).toContain(query);
  const runs = await cli(cwd, 'runs', '--json');
  expect(runs.code).toBe(0);
  const [actual] = JSON.parse(runs.stdout);
  expect(actual).toMatchObject({ status: 'unknown', caseId: 'PROFILE_001', lookup: query });
  const inspected = await cli(cwd, 'inspect', actual.runId);
  expect(inspected.code).toBe(0);
  expect(JSON.parse(inspected.stdout).outcome).toMatchObject({ status: 'unknown', lookup: query });

  const root = join(cwd, 'output/runs');
  const oldStamp = new Date(Date.now() - 90 * 86_400_000).toISOString().replaceAll(':', '-');
  const ready = `${oldStamp}-${randomUUID()}`;
  const pending = `${oldStamp}-${randomUUID()}`;
  for (const [id, status] of [[ready, 'filled'], [pending, 'unknown'], ['ordinary-directory', 'filled']] as const) {
    await mkdir(join(root, id));
    await writeFile(join(root, id, 'run.json'), JSON.stringify({ runId: id, status }));
  }
  const dryClean = await cli(cwd, 'clean', '--older-than-days', '30');
  expect(dryClean.code).toBe(0);
  expect(JSON.parse(dryClean.stdout)).toEqual({ applied: false, runs: [ready] });
  expect(await readdir(root)).toContain(ready);
  const apply = await cli(cwd, 'clean', '--older-than-days', '30', '--apply');
  expect(apply.code).toBe(0);
  expect(JSON.parse(apply.stdout)).toEqual({ applied: true, runs: [ready] });
  expect((await readdir(root)).sort()).toEqual([pending, actual.runId, 'ordinary-directory'].sort());
});

test('定位值只供核对，预览、恢复、错误和工作簿路径不泄漏标识', async ({}, info) => {
  const { run } = await import('../src/core/run.ts');
  const { recoveryProgress } = await import('../src/core/recovery.ts');
  const { initTemplate } = await import('../src/core/template.ts');
  const schema = { moduleId: 'context', version: 1, fields: { target: 'text', memo: 'text' },
    details: { lines: { fields: { sku: 'text', count: 'number' } } } } as const;
  const dataFile = await initTemplate(info.outputPath('private-fixture.xlsx'), schema, {
    rows: [{ case_id: 'CASE', target: 'PrivateReference', memo: 'note' }],
    details: { lines: [{ case_id: 'CASE', line_no: 7, sku: 'SecretItem', count: 0 }] },
  });
  const options = {
    mode: 'fill', system: 'test', environmentName: 'local', dataFile, configFile: info.outputPath('private-config.json'),
    environment: { baseUrl: 'http://127.0.0.1', timeZone: 'UTC', manualLogin: false },
    module: { schema, contextFields: ['target'], detailContextFields: { lines: ['sku'] }, autoSaveNotice: '',
      async open() { throw new Error('不应打开'); }, async assertReady() {}, async fill() {}, async readValues() { return {}; } },
    dryRun: true, json: true, caseId: 'CASE',
  } as const;
  const reports: import('../src/core/run.ts').RunReport[] = [];
  expect(await run({ ...options, onReport: row => reports.push(row) })).toEqual({ exitCode: 0 });
  const data = reports[0]!.effectiveData!;
  expect(data.values).toEqual({ target: '[已脱敏]', memo: 'note' });
  expect(data.details!.lines![0]!.values).toEqual({ sku: '[已脱敏]', count: 0 });
  const recovery = recoveryProgress().describe(options, 'CASE', data);
  expect(recovery.command).toContain('--only memo');
  expect(recovery.guidance.join('')).toContain('占位符');
  expect(JSON.stringify([reports, recovery])).not.toMatch(/PrivateReference|SecretItem|private-fixture|private-config/);
});

test('A06 相对或绝对路径预检错误均保留工作表、行号和字段，不暴露本机目录', async ({}, info) => {
  const cwd = info.outputPath('workspace');
  await mkdir(cwd, { recursive: true });
  const name = 'sample.xlsx';
  const settings = { demo: { local: { baseUrl: 'http://127.0.0.1:1', timeZone: 'UTC' } } };
  await writeFile(join(cwd, 'config.json'), JSON.stringify(settings));
  await writeFile(join(cwd, name), await readFile(profileBook));
  for (const file of [name, join(cwd, name)]) {
    const result = await cli(cwd, 'seed', '--system', 'demo', '--env', 'local', '--module', 'profile',
      '--case', 'PROFILE_LITERAL', '--config', 'config.json', '--data', file, '--dry-run', '--json');
    expect(result.code).toBe(1);
    for (const message of [result.stderr, JSON.parse(result.stdout).runs[0].error]) {
      expect(message).toContain('data / 第 4 行 / employee_code');
      expect(message).toContain('造数需要该字段');
      expect(message).not.toContain(cwd);
      expect(message.match(/第 4 行/g)).toHaveLength(5);
    }
  }
});
