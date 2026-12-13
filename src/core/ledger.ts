import { execFileSync } from 'node:child_process';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { portableEvidence } from './redact.ts';

export const runsRoot = 'output/runs';
const runIdPattern = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[a-f0-9-]{36}$/i;

interface RunRecord {
  runId: string;
  system?: string;
  status: string;
  module: string;
  requestedCase: string;
  caseName?: string;
  data?: { caseName?: string };
  outcome?: { businessId?: string; verified?: boolean; lookup?: string };
  redaction?: { applied: boolean; sensitive: boolean };
  evidence?: string[];
  scenario?: { name: string; runId: string; stepIndex: number };
  [key: string]: unknown;
}

export type RunFilters = {
  system?: string;
  module?: string;
  status?: string;
  scenario?: string;
  scenarioRunId?: string;
  limit?: number;
};

async function paths(): Promise<string[]> {
  const entries = await readdir(runsRoot, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  return entries.filter(entry => entry.isDirectory() && runIdPattern.test(entry.name)).map(entry => entry.name).sort().reverse();
}

export async function inspectRun(runId: string): Promise<RunRecord> {
  if (!runIdPattern.test(runId)) throw new Error('运行标识格式无效');
  const dir = join(runsRoot, runId);
  if (!(await lstat(dir)).isDirectory() || !(await lstat(join(dir, 'run.json'))).isFile()) {
    throw new Error(`没有可读的运行记录 ${runId}`);
  }
  return JSON.parse(await readFile(join(dir, 'run.json'), 'utf8')) as RunRecord;
}

export async function listRuns(filters: RunFilters = {}) {
  if (filters.scenario !== undefined && !filters.scenario.trim()) throw new Error('--scenario 不能为空');
  if (filters.scenarioRunId !== undefined && !runIdPattern.test(filters.scenarioRunId)) {
    throw new Error('--scenario-run 格式无效');
  }
  const results: { runId: string; status: string; module?: string; caseId?: string; caseName?: string;
    businessId?: string; verified?: boolean; lookup?: string; scenario?: string; scenarioRunId?: string; stepIndex?: number }[] = [];
  for (const id of await paths()) {
    try {
      const { runId, system, module, status, requestedCase, caseName, data, outcome, scenario } = await inspectRun(id);
      const scene = scenario && typeof scenario.name === 'string' && scenario.name.trim() &&
        typeof scenario.runId === 'string' && runIdPattern.test(scenario.runId) &&
        Number.isSafeInteger(scenario.stepIndex) && scenario.stepIndex > 0 ? scenario : undefined;
      if ((filters.system !== undefined && system !== filters.system) ||
          (filters.module !== undefined && module !== filters.module) ||
          (filters.status !== undefined && status !== filters.status) ||
          (filters.scenario !== undefined && scene?.name !== filters.scenario) ||
          (filters.scenarioRunId !== undefined && scene?.runId !== filters.scenarioRunId)) continue;
      results.push({ runId, module, status, caseId: requestedCase, caseName: caseName ?? data?.caseName,
        businessId: outcome?.businessId, lookup: outcome?.lookup,
        ...(typeof outcome?.verified === 'boolean' && { verified: outcome.verified }),
        ...(scene && { scenario: scene.name, scenarioRunId: scene.runId, stepIndex: scene.stepIndex }) });
    } catch {
      if (filters.system !== undefined || filters.module !== undefined ||
          filters.scenario !== undefined || filters.scenarioRunId !== undefined ||
          (filters.status !== undefined && filters.status !== '记录不可读')) continue;
      results.push({ runId: id, status: '记录不可读' });
    }
    if (filters.scenarioRunId === undefined && filters.limit !== undefined && results.length >= filters.limit) break;
  }
  if (filters.scenarioRunId !== undefined) {
    results.sort((left, right) => left.stepIndex! - right.stepIndex! || left.runId.localeCompare(right.runId));
    return results.slice(0, filters.limit);
  }
  return results;
}

export async function cleanRuns(days: number, apply: boolean) {
  if (!Number.isSafeInteger(days) || days < 1 || days > 36500) throw new Error('--older-than-days 必须在 1 至 36500 之间');
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().replaceAll(':', '-');
  const candidates: string[] = [];
  for (const id of await paths()) {
    if (id.slice(0, 24) >= cutoff) continue;
    const record = await inspectRun(id).catch(() => undefined);
    if (!record || record.outcome?.verified === false || !['valid', 'planned', 'filled', 'created', 'failed', 'rejected', 'interrupted'].includes(record.status)) continue;
    candidates.push(id);
    if (apply) await rm(join(runsRoot, id), { recursive: true });
  }
  return candidates;
}

export async function exportBundle(runId: string, includeScreenshot: boolean) {
  const record = await inspectRun(runId);
  if (!record.redaction?.applied) throw new Error('该历史记录没有脱敏标记，需要人工审查后另行分享');
  if (includeScreenshot && record.redaction.sensitive) throw new Error('敏感运行禁用截图打包');
  const staging = await mkdtemp(join(tmpdir(), 'pageseed-bundle-'));
  await mkdir('output/bundles', { recursive: true, mode: 0o700 });
  const dest = resolve('output/bundles', `${runId}-${Date.now()}.zip`);
  try {
    const screenshot = join(runsRoot, runId, 'failure.png');
    const exists = includeScreenshot && (await lstat(screenshot).catch(() => undefined))?.isFile();
    const files = ['run.json', 'REVIEW.txt'];
    if (exists) {
      files.push('failure.png');
      await copyFile(screenshot, join(staging, 'failure.png'));
    }
    await writeFile(join(staging, 'run.json'), JSON.stringify(portableEvidence({ ...record, evidence: exists ? ['failure.png'] : [] }), null, 2), { mode: 0o600 });
    await writeFile(join(staging, 'REVIEW.txt'), [
      '分享前人工核查页面、标识符、绝对路径及未在 schema 声明的敏感数据。',
      'trace 可能含会话或页面数据。此包未纳入 trace 和认证文件。',
      exists ? '按明确选择附了截图，分享前检查截图内容。' : '没有导出截图。',
    ].join('\n'), { mode: 0o600 });
    execFileSync('/usr/bin/zip', ['-q', dest, ...files], { cwd: staging });
    return { path: dest, archive: basename(dest) };
  } finally {
    await rm(staging, { recursive: true });
  }
}
