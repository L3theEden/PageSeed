import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseCdpEndpoint } from './attach.ts';
import { isReplayablePageUrl } from './route.ts';

export interface LastRun {
  mode: 'fill' | 'seed';
  system: string;
  env: string;
  module: string;
  dataFile: string;
  caseId: string;
  config?: string;
  cdpUrl?: string;
  url?: string;
  incognito?: boolean;
}

const defaultPath = 'output/.last-run.json';

function location(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !/[\u0000-\u001f\u007f]/.test(value);
}

function normalize(value: unknown): LastRun | undefined {
  if (!value || typeof value !== 'object') return;
  const { mode, system, env, module, dataFile, caseId, config, url, cdpUrl, incognito } = value as Record<string, unknown>;
  if ((mode !== 'fill' && mode !== 'seed') || !location(system) || !location(env) || !location(module) ||
      !location(dataFile) || !location(caseId) || (config !== undefined && !location(config)) ||
      (incognito !== undefined && typeof incognito !== 'boolean')) return;
  const result: LastRun = { mode, system, env, module, dataFile, caseId };
  if (config !== undefined) result.config = config;
  if (url === undefined && cdpUrl === undefined && incognito === undefined) return result;
  if (mode !== 'fill' || !location(url)) return;
  try {
    const page = new URL(url);
    // Retain the full route only when it has no private URL components.
    if (!['http:', 'https:'].includes(page.protocol) || page.username || page.password || !isReplayablePageUrl(page)) return;
    result.url = page.href;
    if (cdpUrl !== undefined) {
      if (!location(cdpUrl)) return;
      const endpoint = parseCdpEndpoint(cdpUrl);
      // A browser-specific WebSocket path is temporary and may contain a session token.
      if (!['http:', 'https:'].includes(endpoint.protocol)) return;
      result.cdpUrl = endpoint.origin;
    }
    if (incognito !== undefined) result.incognito = incognito;
  } catch {
    return;
  }
  return result;
}

export async function clearLastRun(path = defaultPath): Promise<void> {
  await rm(resolve(path), { force: true });
}

export async function writeLastRun(context: LastRun, path = defaultPath): Promise<boolean> {
  const file = resolve(path);
  const record = normalize(context);
  if (!record) {
    // An older target must not be replayed in place of the attempted run.
    await clearLastRun(file);
    return false;
  }
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const pending = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(pending, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    await rename(pending, file);
  } finally {
    await rm(pending, { force: true });
  }
  return true;
}

export async function readLastRun(path = defaultPath): Promise<LastRun> {
  try {
    const file = await open(resolve(path), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await file.stat();
      if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size > 65_536) throw new Error('last 记录权限或格式无效');
      const record = normalize(JSON.parse(await file.readFile('utf8')));
      if (!record) throw new Error('last 记录包含无法安全复跑的目标');
      return record;
    } finally {
      await file.close();
    }
  } catch (cause) {
    throw new Error('没有可复跑的记录。请先执行一次单条 fill 或 seed。', { cause });
  }
}
