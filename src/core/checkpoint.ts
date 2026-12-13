import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { SeedBasis } from './module.ts';
import type { WorkbookCase } from './workbook.ts';

export interface CheckpointTarget {
  system: string;
  environment: string;
  module: string;
  identity: string;
  businessKey: string;
  businessId?: string;
  actions: readonly string[];
  limit: number;
}

interface Options {
  directory: string;
  target: CheckpointTarget;
  basis: SeedBasis;
  templateVersion: number;
  dryRun: boolean;
  resolve(basis: SeedBasis): Promise<{ data: WorkbookCase; materials?: unknown }>;
}

type Header = { version: 1; binding: string; fingerprint: string; reference: string; basis: SeedBasis };
type Stage = { action: string; state: 'ready' | 'intent' | 'receipt' | 'complete'; businessId?: string };
type Entry = { version: 1; previous: string; action: string; state: Stage['state']; businessId?: string; evidence: string };

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.keys(value).sort().flatMap(key => {
      const item = (value as Record<string, unknown>)[key];
      return item === undefined ? [] : [[key, canonical(item)]];
    }));
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  throw new Error('检查点需要可确定比较的 JSON 输入');
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

function normalized(data: WorkbookCase) {
  const lines = (rows: WorkbookCase['items']) => rows?.map(({ lineNo, values }) => ({ lineNo, values }));
  return { caseId: data.caseId, values: data.values, items: lines(data.items),
    details: Object.fromEntries(Object.entries(data.details ?? {}).map(([name, rows]) => [name, lines(rows)])) };
}

async function metadata(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

async function privatePath(path: string, directory: boolean) {
  const info = await metadata(path);
  if (!info || !(directory ? info.isDirectory() : info.isFile()) || (info.mode & 0o077) ||
      (process.getuid && info.uid !== process.getuid())) throw new Error('检查点类型、归属或权限不安全，停止执行');
}

async function read<T>(file: string): Promise<T> {
  try {
    await privatePath(file, false);
    const { value, checksum } = JSON.parse(await readFile(file, 'utf8'));
    if (digest(value) === checksum && value.version === 1) return value;
  } catch { /* Never echo private content, paths or parser diagnostics. */ }
  throw new Error('检查点损坏或版本不兼容，只能人工查证');
}

// Flush the complete record before making it visible. link never replaces an earlier decision.
async function publish(dir: string, name: string, value: unknown) {
  const temp = join(dir, '.' + randomUUID());
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify({ value, checksum: digest(value) }));
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temp, join(dir, name));
    const folder = await open(dir, 'r');
    try { await folder.sync(); } finally { await folder.close(); }
  } finally {
    await unlink(temp);
  }
}

function checkedBasis(basis: SeedBasis, timeZone: string) {
  if (!basis?.runId || !Number.isFinite(Date.parse(basis.now)) || basis.timeZone !== timeZone) {
    throw new Error('原始解析依据缺失或业务时区变化，停止恢复');
  }
  return Object.freeze({ ...basis });
}

/** One private journal per stable target, independent of workbook paths and run ledgers. */
export async function openCheckpoint(options: Options) {
  const { directory, dryRun, templateVersion } = options;
  const target = structuredClone(options.target);
  const { system, module, businessKey, actions, limit } = target;
  if (![system, module, businessKey, target.identity, target.environment, ...actions].every(v => v?.trim()) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > actions.length || new Set(actions).size !== actions.length) {
    throw new Error('缺少检查点目标、身份或动作范围');
  }
  const name = digest({ system, module, businessKey });
  const dir = join(directory, name);
  const owner = randomUUID();
  const lockName = '.owner-' + name;
  const lock = join(directory, lockName);
  let held = false;
  async function assertOwner() {
    if (!held || dryRun || (await read<{ owner: string }>(lock)).owner !== owner) throw new Error('未持有当前目标占用，禁止发送');
  }
  async function dispose() {
    if (!held) return;
    await assertOwner();
    await unlink(lock);
    held = false;
  }
  try {
    if (!dryRun) await mkdir(directory, { recursive: true, mode: 0o700 });
    if (await metadata(directory)) await privatePath(directory, true);
    if (!dryRun) {
      await publish(directory, lockName, { version: 1, owner }).catch(() => { throw new Error('目标已被占用或无法确认占用归属'); });
      held = true;
    } else if (await metadata(lock)) throw new Error('目标已被占用或无法确认占用归属');
    const fresh = !(await metadata(dir));
    if (!fresh) await privatePath(dir, true);

    const binding = digest(target);
    const previous = fresh ? undefined : await read<Header>(join(dir, 'input'));
    if (previous && (!previous.basis || !previous.reference || previous.binding !== binding)) throw new Error('恢复目标、身份或授权动作不一致');
    const basis = checkedBasis(previous?.basis ?? options.basis, options.basis.timeZone);
    const { data, materials } = await options.resolve(basis);
    const fingerprint = digest({ templateVersion, input: normalized(data), materials });
    if (previous && previous.fingerprint !== fingerprint) throw new Error('用例、模板或附件内容已变化，禁止继续');
    const header: Header = previous ?? { version: 1, binding, fingerprint, reference: randomUUID(), basis };
    if (fresh && !dryRun) {
      await mkdir(dir, { mode: 0o700 });
      await publish(dir, 'input', header);
    }

    const files = new Set(fresh ? [] : await readdir(dir));
    files.delete('input');
    const stages: Stage[] = [];
    let id = target.businessId;
    let parent = digest(header);
    for (const [i, action] of actions.slice(0, limit).entries()) {
      const stage: Stage = { action, state: 'ready' };
      stages.push(stage);
      for (const state of ['intent', 'receipt', 'complete'] as const) {
        const name = i + '-' + state;
        if (!files.delete(name)) break;
        const entry = await read<Entry>(join(dir, name));
        if (entry.previous !== parent || entry.action !== action || entry.state !== state || !entry.evidence ||
            (state !== 'intent' && !entry.businessId) || (id && id !== entry.businessId) ||
            (i && stages[i - 1]?.state !== 'complete')) throw new Error('检查点与原始动作或业务编号矛盾');
        parent = digest(entry);
        id = entry.businessId;
        stage.businessId = id;
        stage.state = state;
      }
    }
    if (files.size) throw new Error('检查点存在未识别或中断记录，只能人工查证');

    // Earlier completions must be confirmed against live evidence on *this* invocation.
    let next = 0;
    function current(action: string) {
      const stage = stages[next];
      if (!stage || stage.action !== action) throw new Error('动作越界或前序步骤尚未独立核实');
      return stage;
    }
    async function record(stage: Stage, state: Entry['state'], businessId: string | undefined, evidence: unknown) {
      await assertOwner();
      if (id && id !== businessId) throw new Error('业务编号不一致，停止恢复');
      if (current(stage.action) !== stage) throw new Error('动作位置已变化');
      const entry: Entry = { version: 1, previous: parent, state, action: stage.action, businessId, evidence: digest(evidence) };
      await privatePath(dir, true);
      await publish(dir, next + '-' + state, entry).catch(() => { throw new Error('检查点未能原子发布，禁止重发'); });
      parent = digest(entry);
      stage.state = state;
      stage.businessId = id = businessId;
    }
    return {
      reference: header.reference, basis, data, dispose,
      get stage() { return stages[next] && { ...stages[next]! }; },
      async send<T>(action: string, expected: unknown, observed: unknown, forward: () => Promise<T>) {
        const stage = current(action);
        if (stage.state !== 'ready') throw new Error('已有发送意图，只允许查询原记录');
        if (digest(expected) !== digest(observed)) throw new Error('请求目标或内容不符合授权，禁止发送');
        await record(stage, 'intent', id, expected);
        await assertOwner();
        return forward();
      },
      async receipt(action: string, businessId: string) {
        const stage = current(action);
        if (stage.state !== 'intent' || !businessId.trim()) throw new Error('缺少发送意图或有效回执');
        await record(stage, 'receipt', businessId, businessId);
      },
      async confirm(action: string, businessId: string, verification: { status: 'PASS' | 'FAIL' | 'INCOMPLETE'; summary: unknown }) {
        const stage = current(action);
        await assertOwner();
        if (current(action) !== stage || verification.status !== 'PASS' || !businessId.trim() || (id && id !== businessId) || stage.state === 'ready') {
          throw new Error('缺少可信回执或独立验收未通过，禁止交接');
        }
        if (stage.state === 'intent') await record(stage, 'receipt', businessId, businessId);
        if (stage.state === 'receipt') await record(stage, 'complete', businessId, verification.summary);
        if (current(action) !== stage) throw new Error('动作位置已变化');
        next++;
      },
    };
  } catch (error) {
    await dispose().catch(() => {});
    if (error instanceof Error && !('code' in error) && !(error instanceof TypeError)) throw error;
    throw new Error('私有检查点读写失败，禁止提交');
  }
}
