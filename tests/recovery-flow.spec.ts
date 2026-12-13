import { once } from 'node:events';
import { createServer } from 'node:http';
import { copyFile, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { run, type RunReport } from '../src/core/run.ts';
import { actionCounts } from './support/project.ts';
import { recoverableProfile } from './support/recoverable-profile.ts';

test.use({ trace: 'off', screenshot: 'off' });

async function fixture(demo: string) {
  const counts = actionCounts();
  const state = { fault: '', id: '', counts, afterCommit: async () => {} };
  const server = createServer(async (req, res) => {
    const path = req.url!;
    const submit = req.method === 'POST';
    if (path === '/profile/new') counts.navigation++;
    if (path.startsWith('/api/profiles')) counts.query++;
    let body = '';
    if (submit) {
      counts.submit++;
      for await (const chunk of req) body += chunk;
      if (state.fault === 'redirect') {
        res.writeHead(307, { location: '/profile' }).end();
        return;
      }
      if (state.fault === 'gateway') { res.writeHead(502).end(); return; }
    }
    const response = await fetch(demo + path, {
      method: req.method, headers: { 'content-type': 'application/json' }, body: submit ? body : undefined, redirect: 'manual',
    });
    let output = await response.text();
    if (submit) {
      state.id = JSON.parse(output).id;
      if (state.fault === 'closed') await state.afterCommit();
      if (state.fault === 'lost') { res.destroy(); return; }
      if (state.fault === 'timeout') return;
      if (state.fault === 'wrong-id') output = JSON.stringify({ id: 'P-9999999' });
    }
    if (path.startsWith('/api/profiles?')) {
      if (state.fault === 'login') { res.writeHead(401).end(); return; }
      if (state.fault === 'login-changed') res.setHeader('Set-Cookie', 'fixture_session=changed; Path=/');
      if (state.fault === 'delayed') output = JSON.stringify({ records: [] });
      if (state.fault === 'duplicate') {
        const { records } = JSON.parse(output);
        output = JSON.stringify({ records: [...records, ...records] });
      }
    }
    if (path.startsWith('/api/profiles/') && state.fault === 'difference') {
      output = JSON.stringify({ ...JSON.parse(output), display_name: 'SyntheticMismatch' });
    }
    res.writeHead(response.status, { 'content-type': response.headers.get('content-type')! }).end(output);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('测试服务启动失败');
  return { state, baseUrl: 'http://127.0.0.1:' + address.port, async stop() {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  } };
}

for (const fault of ['none', 'lost', 'closed', 'timeout', 'gateway', 'redirect', 'wrong-id', 'difference']) {
  test('A12/A13/A14 本地存储独立读回，重启只查询且至多转发一次 · ' + fault, async ({ baseURL }, info) => {
    const { state, baseUrl, stop } = await fixture(baseURL!);
    const directory = info.outputPath('private');
    let dataFile = 'data/demo/profile.xlsx';
    const reports: RunReport[] = [];
    const adapter = recoverableProfile(directory);
    const attempt = (dryRun = false) => run({
      mode: 'seed', system: 'demo', environmentName: 'local', environment: { baseUrl, timeZone: 'UTC', manualLogin: false, role: 'local' },
      dataFile, caseId: 'PROFILE_001', module: {
        ...adapter,
        async open(page, environment) {
          await page.exposeFunction('countEdit', () => state.counts.edit++);
          await page.addInitScript(() => document.addEventListener('input', () => {
            (window as unknown as { countEdit(): void }).countEdit();
          }));
          await adapter.open(page, environment);
        },
        async seed(page, input, progress) {
          state.afterCommit = () => page.close();
          return adapter.seed!(page, input, progress);
        },
      }, dryRun, json: true,
      overrides: ['display_name=Private-{{run.id}}-{{today}}'],
      onReport: report => reports.push(report),
    });
    try {
      expect(await attempt(true)).toEqual({ exitCode: 0 });
      expect(state.counts).toEqual(actionCounts());
      await expect(readdir(directory)).rejects.toMatchObject({ code: 'ENOENT' });
      state.fault = fault;
      const first = await attempt();
      const originalEdits = state.counts.edit;
      expect(originalEdits).toBeGreaterThan(0);
      expect(state.counts.submit).toBe(1);
      const [key] = await readdir(directory);
      const initial = (await readdir(join(directory, key!))).sort();
      expect(initial).toContain('0-intent');
      expect(initial.includes('0-complete')).toBe(fault === 'none');
      expect(first.exitCode).toBe(fault === 'none' ? 0 : fault === 'difference' ? 1 : 2);
      if (fault === 'difference' || fault === 'none') {
        expect(first.outcome).toMatchObject({ status: 'created', verified: fault === 'none', businessId: state.id });
      }
      if (state.id) {
        const result = await fetch(baseURL + '/api/profiles/' + state.id);
        expect(await result.json()).toMatchObject({ id: state.id, employee_code: '000271',
          display_name: expect.stringContaining(reports[1]!.runId), allowance: 0, active: false });
      }
      const journal = join('output/runs', reports[1]!.runId, 'run.json');
      expect(await readFile(journal, 'utf8')).not.toMatch(/Private-|SyntheticMismatch/);
      // Only this test's synthetic ledger is removed. The private checkpoint is independent.
      if (fault === 'lost') await rm(journal);
      dataFile = info.outputPath('renamed.xlsx');
      await copyFile('data/demo/profile.xlsx', dataFile);
      if (fault === 'lost') for (const unavailable of ['delayed', 'duplicate', 'login', 'login-changed']) {
        state.fault = unavailable;
        expect((await attempt()).exitCode).toBe(2);
        expect(state.counts.submit).toBe(1);
      }
      state.fault = '';
      const resumed = await attempt();
      if (['redirect', 'gateway', 'wrong-id'].includes(fault)) expect(resumed.exitCode).toBe(2);
      else expect(resumed).toMatchObject({ exitCode: 0, outcome: { status: 'created', verified: true, businessId: state.id } });
      expect(state.counts.navigation).toBe(1);
      expect(state.counts.submit).toBe(1);
      expect(reports.at(-1)?.steps.map(step => step.step)).not.toContain('page.fill');
      expect(JSON.stringify(reports)).not.toMatch(/Private-|SyntheticMismatch/);
      expect(state.counts.edit).toBe(originalEdits);
      const states = (await readdir(join(directory, key!))).sort();
      expect(states).toContain('0-intent');
      expect(states.includes('0-complete')).toBe(resumed.exitCode === 0);
      await info.attach('recovery', { contentType: 'application/json',
        body: JSON.stringify({ fault, counts: state.counts, initial, states,
          results: reports.map(report => ({ status: report.status,
            verified: report.outcome?.status === 'created' ? report.outcome.verified : undefined })) }) });
    } finally {
      await stop();
    }
  });
}
