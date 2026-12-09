import { readFile } from 'node:fs/promises';
import type { Environment } from './module.ts';

export async function loadEnvironment(file: string, system: string, name: string): Promise<Environment> {
  const settings = JSON.parse(await readFile(file, 'utf8')) as Record<string, Record<string, unknown>>;
  const candidate = Object.hasOwn(settings, system) ? settings[system] : undefined;
  const config = candidate && Object.hasOwn(candidate, name) ? candidate[name] : undefined;
  if (typeof config !== 'object' || config === null) {
    throw new Error(`环境不存在 ${system}/${name}（${file}）`);
  }
  const { baseUrl, timeZone, storageState, manualLogin } = config as Partial<Environment>;
  if (typeof baseUrl !== 'string' || typeof timeZone !== 'string' || typeof manualLogin !== 'boolean' ||
      (storageState !== undefined && (typeof storageState !== 'string' || storageState === ''))) {
    throw new Error(`环境字段无效 ${system}/${name}（${file}）`);
  }
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('baseUrl 必须使用 HTTP 或 HTTPS，且不得内嵌凭证');
  }
  new Intl.DateTimeFormat('zh-CN', { timeZone });
  return { baseUrl: url.href, timeZone, storageState, manualLogin };
}
