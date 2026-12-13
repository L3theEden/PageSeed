import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { parseCdpEndpoint } from './attach.ts';
import type { Environment } from './module.ts';
import { assertAllowedOrigin, globalBlocklist, parseOriginList } from './route.ts';

type RecordValue = Record<string, unknown>;
type RawEnvironments = Record<string, Record<string, RecordValue>>;
interface EnvironmentDefaults {
  defaultSystem?: string;
  defaultEnv?: string;
}
type Settings = { environments: RawEnvironments; blockedOrigins: readonly string[]; defaults: EnvironmentDefaults };
export const environmentDefaults = Symbol('environment defaults');
export type Environments = Record<string, Record<string, Environment>> & {
  readonly [globalBlocklist]?: readonly string[];
  readonly [environmentDefaults]?: EnvironmentDefaults;
};

const baseFile = 'config/environments.json';
const localFile = 'config/environments.local.json';
const safeName = /^[a-z0-9][a-z0-9_.-]*$/i;

function record(value: unknown, where: string): RecordValue {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${where} 应为 JSON 对象`);
  }
  return value as RecordValue;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function origins(value: unknown, field: string): readonly string[] | undefined {
  return value === undefined ? undefined : parseOriginList(value, field);
}

function defaultName(value: unknown, field: string): string | undefined {
  if (value === undefined) return;
  if (typeof value !== 'string' || !safeName.test(value)) throw new Error(`${field} 应为有效名称`);
  return value;
}

async function readSettings(file: string, options: { optional?: boolean; defaultsOnly?: boolean } = {}): Promise<Settings> {
  let input: string;
  try {
    input = await readFile(file, 'utf8');
  } catch (error) {
    if (options.optional && isMissing(error)) return { environments: {}, blockedOrigins: [], defaults: {} };
    throw new Error(`无法读取环境配置 ${file}`, { cause: error });
  }
  let content: unknown;
  try {
    content = JSON.parse(input);
  } catch (error) {
    throw new Error(`${file} 包含无效 JSON`, { cause: error });
  }
  const { _defaults, ...systems } = record(content, file);
  const rawDefaults = _defaults === undefined ? {} : record(_defaults, `${file} / _defaults`);
  const unknownDefault = Object.keys(rawDefaults).find(key => !['blockedOrigins', 'defaultSystem', 'defaultEnv'].includes(key));
  if (unknownDefault) throw new Error(`${file} / _defaults 包含未知配置字段 ${unknownDefault}`);
  const blockedOrigins = origins(rawDefaults.blockedOrigins, `${file} / _defaults.blockedOrigins`) ?? [];
  const defaults: EnvironmentDefaults = {};
  const defaultSystem = defaultName(rawDefaults.defaultSystem, `${file} / _defaults.defaultSystem`);
  const defaultEnv = defaultName(rawDefaults.defaultEnv, `${file} / _defaults.defaultEnv`);
  if (defaultSystem !== undefined) defaults.defaultSystem = defaultSystem;
  if (defaultEnv !== undefined) defaults.defaultEnv = defaultEnv;
  if (options.defaultsOnly) return { environments: {}, blockedOrigins, defaults };
  const environments = Object.fromEntries(Object.entries(systems).map(([system, environments]) => {
    if (!safeName.test(system)) throw new Error(`${file} 的系统名无效`);
    return [system, Object.fromEntries(Object.entries(record(environments, `${file} / ${system}`)).map(([name, value]) => {
      if (!safeName.test(name)) throw new Error(`${file} 的环境名无效`);
      return [name, record(value, `${file} / ${system}/${name}`)];
    }))];
  }));
  return { environments, blockedOrigins, defaults };
}

export async function loadEnvironmentDefaults(file?: string): Promise<EnvironmentDefaults> {
  if (file !== undefined) return (await readSettings(file, { defaultsOnly: true })).defaults;
  const [primary, local] = await Promise.all([
    readSettings(baseFile, { optional: true, defaultsOnly: true }),
    readSettings(localFile, { optional: true, defaultsOnly: true }),
  ]);
  return { ...primary.defaults, ...local.defaults };
}

function ownEntry<T>(source: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(source, key) ? source[key] : undefined;
}

function mergeSettings(defaults: RawEnvironments, local: RawEnvironments): RawEnvironments {
  return Object.fromEntries([...new Set([...Object.keys(defaults), ...Object.keys(local)])].map(system => {
    const first = ownEntry(defaults, system) ?? {};
    const second = ownEntry(local, system) ?? {};
    return [system, Object.fromEntries([...new Set([...Object.keys(first), ...Object.keys(second)])].map(name => {
      const original = ownEntry(first, name) ?? {};
      const override = ownEntry(second, name) ?? {};
      const merged = { ...original, ...override };
      const denyField = `${system}/${name} / blockedOrigins`;
      if (original.blockedOrigins !== undefined && override.blockedOrigins !== undefined) {
        merged.blockedOrigins = [...parseOriginList(original.blockedOrigins, denyField), ...parseOriginList(override.blockedOrigins, denyField)];
      }
      for (const key of ['proxy', 'loginDetection']) {
        if (original[key] != null && override[key] != null) {
          const location = `${system}/${name} / ${key}`;
          merged[key] = { ...record(original[key], location), ...record(override[key], location) };
        }
      }
      return [name, merged];
    }))];
  }));
}

function validUrl(value: string, field: string, base?: string): string {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new Error(`${field} 应为有效网址`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${field} 应为 HTTP(S) 网址，凭证应通过独立配置提供`);
  }
  return url.href;
}

function text(value: unknown, field: string): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} 应为非空字符串`);
  return value;
}

function milliseconds(value: unknown, field: string, minimum: number): number | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > 2_147_483_647) {
    throw new Error(`${field} 应为至少 ${minimum} 毫秒的整数`);
  }
  return value;
}

function boolean(value: unknown, field: string): boolean | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'boolean') throw new Error(`${field} 应为 true 或 false`);
  return value;
}

function parseEnvironment(config: RecordValue, name: string, globalDeny: readonly string[]): Environment {
  const validFields = new Set(['baseUrl', 'timeZone', 'manualLogin', 'storageState', 'timeoutMs',
    'navigationTimeoutMs', 'channel', 'cdpUrl', 'proxy', 'ignoreHTTPSErrors', 'slowMo', 'role',
    'loginDetection', 'loginUrl', 'loginCheckUrl', 'allowedOrigins', 'blockedOrigins']);
  const invalidField = Object.keys(config).find(key => !validFields.has(key));
  if (invalidField) throw new Error(`${name} 包含未知配置字段 ${invalidField}`);
  const rawBase = text(config.baseUrl, 'baseUrl');
  const timeZone = text(config.timeZone, 'timeZone');
  if (!rawBase || !timeZone) throw new Error('缺少 baseUrl 或 timeZone');
  const baseUrl = validUrl(rawBase, 'baseUrl');
  try {
    new Intl.DateTimeFormat('zh-CN', { timeZone });
  } catch {
    throw new Error('timeZone 应为有效时区，例如 Asia/Shanghai');
  }
  const channel = text(config.channel, 'channel');
  if (channel !== undefined && channel !== 'chrome' && channel !== 'msedge') {
    throw new Error('channel 应为 chrome 或 msedge');
  }
  const proxy = config.proxy == null ? undefined : record(config.proxy, 'proxy');
  const server = proxy && text(proxy.server, 'proxy.server');
  if (proxy && !server) throw new Error('proxy 缺少 server');
  if (server) {
    let endpoint: URL;
    try {
      endpoint = new URL(server.includes('://') ? server : `http://${server}`);
    } catch {
      throw new Error('proxy.server 应为有效代理地址');
    }
    if (!['http:', 'https:', 'socks4:', 'socks5:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
      throw new Error('proxy.server 应为 HTTP(S) 或 SOCKS 地址，凭证通过 proxy.username/password 提供');
    }
  }
  const loginDetection = config.loginDetection == null ? undefined : record(config.loginDetection, 'loginDetection');
  const rawLoginUrl = text(config.loginUrl, 'loginUrl');
  const rawLoginCheckUrl = text(config.loginCheckUrl, 'loginCheckUrl');
  const rawLoginPrefix = loginDetection && text(loginDetection.urlPrefix, 'loginDetection.urlPrefix');
  const selector = loginDetection && text(loginDetection.selector, 'loginDetection.selector');
  const cdpUrl = text(config.cdpUrl, 'cdpUrl');
  const allowedOrigins = origins(config.allowedOrigins, 'allowedOrigins');
  const ownDenied = origins(config.blockedOrigins, 'blockedOrigins');
  if (loginDetection && !rawLoginPrefix && !selector) throw new Error('loginDetection 至少需要 urlPrefix 或 selector');

  return {
    baseUrl,
    timeZone,
    manualLogin: boolean(config.manualLogin, 'manualLogin') ?? false,
    storageState: text(config.storageState, 'storageState'),
    timeoutMs: milliseconds(config.timeoutMs, 'timeoutMs', 1),
    navigationTimeoutMs: milliseconds(config.navigationTimeoutMs, 'navigationTimeoutMs', 1),
    channel,
    cdpUrl: cdpUrl ? parseCdpEndpoint(cdpUrl).href : undefined,
    allowedOrigins,
    blockedOrigins: ownDenied ? [...new Set([...globalDeny, ...ownDenied])] : (globalDeny.length ? globalDeny : undefined),
    proxy: proxy && server ? {
      server,
      bypass: text(proxy.bypass, 'proxy.bypass'),
      username: text(proxy.username, 'proxy.username'),
      password: text(proxy.password, 'proxy.password'),
    } : undefined,
    ignoreHTTPSErrors: boolean(config.ignoreHTTPSErrors, 'ignoreHTTPSErrors'),
    slowMo: milliseconds(config.slowMo, 'slowMo', 0),
    role: text(config.role, 'role'),
    loginDetection: loginDetection ? {
      urlPrefix: rawLoginPrefix ? validUrl(rawLoginPrefix, 'loginDetection.urlPrefix', baseUrl) : undefined,
      selector,
    } : undefined,
    loginUrl: rawLoginUrl ? validUrl(rawLoginUrl, 'loginUrl', baseUrl) : undefined,
    loginCheckUrl: rawLoginCheckUrl ? validUrl(rawLoginCheckUrl, 'loginCheckUrl', baseUrl) : undefined,
  };
}

export function defaultStatePath(system: string, name: string): string {
  if (!safeName.test(system) || !safeName.test(name)) throw new Error('系统名和环境名不能用作会话路径');
  return join('.auth', system, `${name}.json`);
}

export function environmentSnippet(system: string, name: string, baseUrl: string, timeZone: string, port: number) {
  if (!safeName.test(system) || !safeName.test(name)) throw new Error('系统名或环境名无效');
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('--port 必须在 1024 至 65535 之间');
  const url = new URL(validUrl(baseUrl, '--base-url'));
  if (url.search || url.hash) throw new Error('--base-url 应填写不含查询参数和锚点的环境网址');
  const template = { baseUrl: url.href, timeZone, cdpUrl: `http://127.0.0.1:${port}` };
  parseEnvironment(template, `${system}/${name}`, []);
  return { [system]: { [name]: template } };
}

export async function loadEnvironments(configFile?: string): Promise<Environments> {
  const explicit = configFile !== undefined;
  const [primary, local, selected] = await Promise.all([
    readSettings(baseFile, { optional: explicit, defaultsOnly: explicit }),
    readSettings(localFile, { optional: true, defaultsOnly: explicit }),
    explicit ? readSettings(configFile) : undefined,
  ]);
  const raw = selected?.environments ?? mergeSettings(primary.environments, local.environments);
  const globalDeny = [...new Set([...primary.blockedOrigins, ...local.blockedOrigins, ...(selected?.blockedOrigins ?? [])])];
  const loaded = Object.fromEntries(await Promise.all(Object.entries(raw).map(async ([system, entries]) => {
    const environments = await Promise.all(Object.entries(entries).map(async ([name, settings]) => {
      try {
        const env = parseEnvironment(settings, `${system}/${name}`, globalDeny);
        if (!env.storageState) {
          const file = defaultStatePath(system, name);
          try {
            await access(file);
            env.storageState = file;
          } catch (error) {
            if (!isMissing(error)) throw new Error(`无法访问会话文件 ${file}`, { cause: error });
          }
        }
        return [name, env];
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`环境 ${system}/${name} 配置错误，${message}`, { cause: error });
      }
    }));
    return [system, Object.fromEntries(environments)];
  })));
  // An explicit file owns its target systems. Keep the repository's
  // environment-name preference when the explicit file doesn't provide one.
  const defaults = selected
    ? { defaultEnv: primary.defaults.defaultEnv, ...selected.defaults }
    : { ...primary.defaults, ...local.defaults };
  return Object.assign(loaded, {
    [globalBlocklist]: globalDeny,
    [environmentDefaults]: defaults,
  });
}

export async function loadEnvironment(file: string | undefined, system: string, name: string): Promise<Environment> {
  const all = await loadEnvironments(file);
  return resolveEnvironment(all, system, name, file).environment;
}

export function resolveEnvironment(all: Environments, system: string, name?: string, file?: string) {
  const systemEnvs = ownEntry(all, system);
  const configuredDefault = all[environmentDefaults]?.defaultEnv;
  const names = Object.keys(systemEnvs ?? {});
  const preferred = configuredDefault && names.includes(configuredDefault) ? configuredDefault : undefined;
  const selected = name ?? preferred ?? (names.length === 1 ? names[0] : undefined);
  if (selected === undefined && names.length > 1) {
    throw new Error(`系统 ${system} 有多个环境，请用 --env 指定或配置 _defaults.defaultEnv。可选环境 ${names.join('、')}`);
  }
  const environment = selected !== undefined && systemEnvs && ownEntry(systemEnvs, selected);
  if (!environment || selected === undefined) {
    throw new Error(`环境不存在 ${system}/${selected ?? '（缺少 --env）'}（${file ?? `${baseFile} 与 ${localFile}`}）`);
  }
  return { system, env: selected, environment };
}

export function launchOptions(env: Environment, headless: boolean) {
  return { headless, channel: env.channel, proxy: env.proxy, slowMo: env.slowMo };
}

export function contextOptions(env: Environment): NonNullable<Parameters<Browser['newContext']>[0]> {
  return { storageState: env.storageState, timezoneId: env.timeZone, ignoreHTTPSErrors: env.ignoreHTTPSErrors };
}

export class LoginRequiredError extends Error {
  constructor() {
    super('登录状态缺失或已过期，请运行 ps login --system <系统> --env <环境> 刷新会话。');
    this.name = 'LoginRequiredError';
  }
}

export async function assertAuthenticated(page: Page, env: Environment): Promise<void> {
  const rule = env.loginDetection;
  if (!rule) return;
  if ((rule.urlPrefix && page.url().startsWith(new URL(rule.urlPrefix, env.baseUrl).href)) ||
      (rule.selector && await page.locator(rule.selector).first().isVisible())) {
    throw new LoginRequiredError();
  }
}

export async function navigate(page: Page, url: string, env: Environment): Promise<void> {
  assertAllowedOrigin(url, env);
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: env.navigationTimeoutMs ?? 15_000 }).catch(error => {
    throw new Error('页面打开失败，请检查地址、网络、代理、证书或导航超时设置。', { cause: error });
  });
  assertAllowedOrigin(page.url(), env);
  if (response?.status() === 401) throw new LoginRequiredError();
  await assertAuthenticated(page, env);
  if (response && response.status() >= 400) throw new Error(`页面打开失败（HTTP ${response.status()}）`);
}
