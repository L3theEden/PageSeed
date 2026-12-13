import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Browser } from '@playwright/test';
import type { PageModule, SeedOutcome } from '../src/core/index.ts';
import { runScenario } from '../src/core/index.ts';
import { run } from '../src/core/run.ts';
import type { RunOptions, RunReport } from '../src/core/run.ts';
import { profileModule } from '../src/systems/demo/modules/profile/page.ts';
import { actionCounts, temporaryProject } from './support/project.ts';

test.use({ trace: 'off' });

function options(baseUrl: string, module: PageModule): RunOptions {
  return { mode: 'seed', system: 'demo', environmentName: 'local',
    environment: { baseUrl, timeZone: 'UTC', manualLogin: false }, module, json: true,
    dataFile: profileModule.dataFile, caseId: 'PROFILE_001' };
}

test('A11 校验覆写后才做离线预检，禁止无 Seed 的模块进入钩子，预览释放资源', async ({ baseURL }) => {
  const counts = actionCounts();
  const reports: RunReport[] = [];
  let disposed = 0;
  const observed: unknown[] = [];
  const module: PageModule = {
    ...profileModule,
    async prepareSeed(data, ctx) {
      observed.push([data.values.allowance, ctx.dryRun, ctx.params.mode, ctx.environmentName]);
      if (ctx.params.mode === 'fail') throw new Error('材料不符合要求');
      return {
        async beforeOpen() { counts.query++; return undefined; },
        async dispose() { disposed++; },
      };
    },
    async open() { counts.navigation++; },
    async seed() { counts.submit++; throw new Error('不应提交'); },
  };
  const preview = { ...options(baseURL!, module), overrides: ['allowance=11'], dryRun: true, record: true,
    params: { mode: 'preview' }, onReport(report: RunReport) { reports.push(report); } };
  expect(await run({ ...preview, module: { ...module, seed: undefined } })).toEqual({ exitCode: 1 });
  expect(reports[0]?.error).toContain('未注册独立 Seed');
  expect(await run({ ...preview, overrides: ['allowance=oops'] })).toEqual({ exitCode: 1 });
  expect(observed).toEqual([]);
  expect(await run(preview)).toEqual({ exitCode: 0 });
  expect(await run({ ...preview, params: { mode: 'fail' } })).toEqual({ exitCode: 1 });
  expect(observed).toEqual([[11, true, 'preview', 'local'], [11, true, 'fail', 'local']]);
  expect(reports.map(report => report.status)).toEqual(['failed', 'failed', 'planned', 'failed']);
  expect(reports.flatMap(report => report.steps.map(step => step.step))).not.toContain('browser.launch');
  expect(disposed).toBe(1);
  expect(counts).toEqual(actionCounts());
});

test('A12/A14 恢复、拒绝和未决均绕开新建，清理异常不抹掉创建事实或遗留浏览器', async ({ baseURL }, info) => {
  const counts = actionCounts();
  const outcomes: [SeedOutcome, number][] = [
    [{ status: 'created', businessId: 'synthetic-1', evidence: {}, verified: true }, 0],
    [{ status: 'created', businessId: 'synthetic-2', evidence: { status: 'FAIL' }, verified: false }, 1],
    [{ status: 'created', businessId: 'legacy', evidence: {} }, 0],
    [{ status: 'rejected', reason: '拒绝' }, 1],
    [{ status: 'unknown', reason: '未决', lookup: '原键' }, 2],
  ];
  let disposed = 0;
  const browsers: Browser[] = [];
  for (const [outcome, exitCode] of outcomes) {
    const reports: RunReport[] = [];
    const result = await run({ ...options(baseURL!, {
      ...profileModule,
      async prepareSeed() {
        return {
          isolated: true,
          async beforeOpen(page) {
            browsers.push(page.context().browser()!);
            page.on('request', () => counts.navigation++);
            counts.query++;
            return outcome;
          },
          async dispose() { disposed++; throw new Error('private-cleanup-marker'); },
        };
      },
      async open() { counts.navigation++; }, async fill() { counts.edit++; }, async seed() { counts.submit++; return outcome; },
    }), onReport: report => reports.push(report) });
    expect(result).toEqual({ exitCode, outcome });
    expect(reports[0]).toMatchObject({ outcome, status: outcome.status,
      steps: expect.arrayContaining([expect.objectContaining({ step: 'seed.disposeFailed' })]) });
    const saved = await readFile(join('output/runs', reports[0]!.runId, 'run.json'), 'utf8');
    expect(saved).not.toContain('private-cleanup-marker');
    expect(JSON.parse(saved)).toMatchObject({ outcome });
    expect(browsers.at(-1)?.isConnected()).toBe(false);
  }
  expect(disposed).toBe(outcomes.length);
  expect(counts).toEqual({ ...actionCounts(), query: outcomes.length });
  await info.attach('before-open', { contentType: 'application/json', body: JSON.stringify({ counts, disposed }) });
});

test('A12 独立上下文禁止 Service Worker，提交前复核身份，异常或 SIGINT 也释放资源', async ({ baseURL }) => {
  for (const failure of ['none', 'identity', 'throw', 'interrupt']) {
    const order: string[] = [];
    let identity = 'record-one';
    const result = await run(options(baseURL!, {
      ...profileModule,
      async prepareSeed() {
        order.push('prepare');
        return {
          isolated: true,
          async beforeOpen(page) {
            order.push('before');
            if (failure === 'throw') throw new Error('check failed');
            if (failure === 'interrupt') process.emit('SIGINT');
            else page.on('console', message => {
              if (message.text().includes('Service Worker registration blocked')) order.push('blocked');
            });
            return undefined;
          },
          async beforeSubmit() { order.push('check'); if (failure === 'identity') identity = 'changed'; },
          async dispose() { order.push('dispose'); },
        };
      },
      async open(page, env) {
        order.push('open');
        await profileModule.open(page, env);
        await page.evaluate(() => navigator.serviceWorker.register('/local-worker.js').catch(() => undefined));
      },
      async readIdentity() { return identity; },
      async fill() { order.push('fill'); },
      async seed() { order.push('seed'); return { status: 'created', businessId: 'confirmed', evidence: {}, verified: true }; },
    }));
    expect(result.exitCode).toBe(failure === 'none' ? 0 : failure === 'interrupt' ? 130 : 1);
    expect(order).toEqual(['prepare', 'before', ...(['none', 'identity'].includes(failure)
      ? ['open', 'blocked', 'fill', 'check'] : []), ...(failure === 'none' ? ['seed'] : []), 'dispose']);
  }
});

test('A14 捕获异常和返回成功均不能绕过验收失败，要求独立上下文的模块拒绝共享', async ({ baseURL }) => {
  for (const isolated of [false, true]) {
    const actions: string[] = [];
    const module: PageModule = {
      ...profileModule,
      async prepareSeed() {
        return {
          isolated,
          async beforeOpen() {
            actions.push('lookup');
            return { status: 'created', businessId: 'saved-id', evidence: { status: 'FAIL' }, verified: false };
          },
          async dispose() { actions.push('dispose'); },
        };
      },
      async fill() { actions.push('edit'); },
    };
    const { environment } = options(baseURL!, module);
    const attempts: string[] = [];
    const report = await runScenario({ mode: 'seed', system: 'demo', name: 'halt', defaultEnv: 'local', environment,
      getModule: () => module, resolveEnvironment: () => environment, async scenario(ctx) {
        const first = { module: 'profile', caseId: 'PROFILE_001' };
        await ctx.seed(first);
        if (!isolated) for (const mode of ['fill', 'seed'] as const) {
          try { await ctx[mode](first); } catch { attempts.push(mode); }
        }
        return 0;
      } });
    expect(report.exitCode).toBe(1);
    expect(report.steps).toHaveLength(1);
    if (isolated) expect(report.steps[0]?.error).toContain('独立上下文');
    else expect(report.steps[0]).toMatchObject({ status: 'created', outcome: { businessId: 'saved-id', verified: false } });
    expect(attempts).toEqual(isolated ? [] : ['fill', 'seed']);
    expect(actions).toEqual(isolated ? ['dispose'] : ['lookup', 'dispose']);
  }
});

test('A14 CLI 验收失败终止批量，JSON、runs、inspect 与 clean 保留编号和差异', async ({ baseURL }, info) => {
  const root = info.outputPath('ledger');
  const cli = await temporaryProject(root);
  const config = { demo: { local: { baseUrl: baseURL, timeZone: 'UTC' } } };
  await writeFile(join(root, 'config/environments.json'), JSON.stringify(config));
  await mkdir(join(root, 'data/demo'), { recursive: true });
  await writeFile(join(root, profileModule.dataFile), await readFile(profileModule.dataFile));
  const file = join(root, 'src/systems/demo/modules/profile/page.ts');
  await writeFile(file, (await readFile(file, 'utf8')).replace('seed: submitProfile,', `
    seed: submitProfile,
    async prepareSeed() { return { async beforeOpen() {
      return { status: 'created', verified: false, businessId: 'saved-id', evidence: { status: 'FAIL' } };
    } }; },`));
  const result = await cli('seed', '--system', 'demo', '--module', 'profile', '--all', '--json')
    .then(() => { throw new Error('未阻止批量'); }, error => error);
  expect(result.code).toBe(1);
  await expect(cli('last', '--dry-run')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('没有可复跑') });
  const parsed = JSON.parse(result.stdout);
  expect(parsed.runs).toHaveLength(1);
  const record = parsed.runs[0];
  expect(record.outcome).toMatchObject({ status: 'created', verified: false, businessId: 'saved-id', evidence: { status: 'FAIL' } });
  expect(JSON.parse((await cli('inspect', record.runId)).stdout)).toEqual(record);
  expect(JSON.parse((await cli('runs', '--json')).stdout)).toMatchObject([{ verified: false, businessId: 'saved-id' }]);
  const ids = ['2020-01-01T00-00-00.000Z-', '2020-01-02T00-00-00.000Z-'].map(prefix => prefix + '0'.repeat(36));
  for (const [index, id] of ids.entries()) {
    const dir = join(root, 'output/runs', id);
    await mkdir(dir);
    await writeFile(join(dir, 'run.json'), JSON.stringify({ ...record, runId: id, outcome: index ? { businessId: 'old' } : record.outcome }));
  }
  expect((await cli('runs')).stdout).toMatch(/未通过[\s\S]*未声明/);
  expect(JSON.parse((await cli('clean', '--apply', '--older-than-days', '1')).stdout).runs).toEqual([ids[1]]);
  expect(JSON.parse((await cli('inspect', ids[0]!)).stdout).outcome).toEqual(record.outcome);
});

test('A02 托管入口重定向到同路径错误子表、禁止来源预检均不能编辑或提交', async ({ baseURL }) => {
  for (const blocked of [false, true]) {
    const calls: string[] = [];
    const args = options(baseURL!, {
      ...profileModule, urlQuery: { tab: 'detail' },
      async prepareSeed() {
        return { async beforeOpen() { calls.push('lookup'); return undefined; } };
      },
      async open(page) { calls.push('open'); await page.goto(baseURL + '/profile/new?tab=other'); },
      async fill() { calls.push('fill'); },
      async seed() { calls.push('submit'); return { status: 'rejected', reason: 'not allowed' }; },
    });
    const result = await run({ ...args, environment: {
      ...args.environment, blockedOrigins: blocked ? [new URL(baseURL!).origin] : [],
    } });
    expect(result.exitCode).toBe(1);
    expect(calls).toEqual(blocked ? [] : ['lookup', 'open']);
  }
});

test('A13/A14 last 仅保留确认可交接的单条 Seed，未决结果移除旧入口', async ({ baseURL }, info) => {
  const root = info.outputPath('last');
  const cli = await temporaryProject(root);
  await writeFile(join(root, 'config/environments.json'), JSON.stringify({ demo: { local: { baseUrl: baseURL, timeZone: 'UTC' } } }));
  await mkdir(join(root, 'data/demo'), { recursive: true });
  await writeFile(join(root, profileModule.dataFile), await readFile(profileModule.dataFile));
  const file = join(root, 'src/systems/demo/modules/profile/page.ts');
  await writeFile(file, (await readFile(file, 'utf8')).replace('seed: submitProfile,', `
    seed: submitProfile,
    async prepareSeed(row) { return { async beforeOpen() {
      if (row.caseId === 'PROFILE_001') return { status: 'created', verified: true, businessId: 'safe', evidence: {} };
      return { status: 'unknown', reason: '回执待核实', lookup: '按原键只读核查' };
    } }; },`));
  const args = ['seed', '--system', 'demo', '--module', 'profile', '--json', '--case'];
  expect(JSON.parse((await cli(...args, 'PROFILE_001')).stdout).exitCode).toBe(0);
  expect(JSON.parse((await cli('last', '--dry-run', '--json')).stdout).runs[0]).toMatchObject({
    requestedCase: 'PROFILE_001', status: 'planned', mode: 'seed',
  });
  await expect(cli(...args, 'PROFILE_002')).rejects.toMatchObject({ code: 2 });
  await expect(cli('last', '--dry-run')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('没有可复跑') });
});
