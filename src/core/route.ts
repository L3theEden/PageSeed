import type { Environments } from './environment.ts';
import type { Environment, PageModule } from './module.ts';

export const globalBlocklist = Symbol('global blocked origins');

type Systems = ReadonlyMap<string, ReadonlyMap<string, PageModule>>;

export interface ExplicitRoute {
  system?: string;
  env?: string;
  module?: string;
}

function httpUrl(value: string | URL, field: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${field} 应为完整的 HTTP(S) 网址`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${field} 应为无内嵌凭证的 HTTP(S) 网址`);
  }
  return url;
}

export function parseOriginList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`${field} 应为 HTTP(S) 来源数组`);
  }
  return [...new Set(value.map((item: string) => {
    const url = httpUrl(item, field);
    if (url.href !== `${url.origin}/` || url.hostname.includes('*') || !/^https?:\/\/[^/?#\\\s]+\/?$/i.test(item)) {
      throw new Error(`${field} 只接受协议、主机和端口`);
    }
    return url.origin;
  }))];
}

function isAllowed(origin: string, environment: Environment): boolean {
  return origin === new URL(environment.baseUrl).origin || (environment.allowedOrigins?.includes(origin) ?? false);
}

function blocked(origin: string): never {
  throw new Error(`目标来源 ${origin} 命中 blockedOrigins，操作已拦截`);
}

export function assertAllowedOrigin(value: string | URL, environment: Environment): void {
  const { origin } = httpUrl(value, '目标网址');
  if (environment.blockedOrigins?.includes(origin)) blocked(origin);
  if (!isAllowed(origin, environment)) {
    throw new Error(`目标来源 ${origin} 未列入当前环境的 baseUrl / allowedOrigins`);
  }
}

function matchesPath(pathname: string, pattern: string): boolean {
  if (!pattern.startsWith('/') || /[?#\\]/.test(pattern)) throw new Error(`模块 urlPatterns 路径无效 ${pattern}`);
  const actual = pathname.slice(1).split('/');
  const segments = pattern.slice(1).split('/');
  return segments.every((segment, index) => {
    const last = index === segments.length - 1;
    if (segment === '**' && last) return true;
    if (segment.includes('*') && segment !== '*') throw new Error(`模块 urlPatterns 通配无效 ${pattern}`);
    const part = actual[index];
    const matched = segment === '*' ? Boolean(part) : part === segment;
    return matched && (!last || segments.length === actual.length);
  });
}

export function resolveEnvironmentByUrl(
  value: string | URL,
  environments: Environments,
  explicit: Pick<ExplicitRoute, 'system' | 'env'> = {},
) {
  const url = httpUrl(value, '目标网址');
  if (environments[globalBlocklist]?.includes(url.origin)) blocked(url.origin);
  const scoped = Object.entries(environments).flatMap(([system, systemEnvironments]) => {
    if (explicit.system !== undefined && system !== explicit.system) return [];
    return Object.entries(systemEnvironments)
      .filter(([env]) => explicit.env === undefined || env === explicit.env)
      .map(([env, environment]) => ({ system, env, environment }));
  });
  if (!scoped.length && (explicit.system !== undefined || explicit.env !== undefined)) {
    throw new Error('指定的系统或环境不存在，请检查 --system / --env');
  }
  const candidates = scoped.filter(({ environment }) => isAllowed(url.origin, environment));
  if (candidates.length > 1) {
    const names = candidates.map(({ system, env }) => `${system}/${env}`).join('、');
    throw new Error(`网址匹配多个环境 ${names}，请补充 --system / --env`);
  }
  const selection = candidates[0];
  if (selection === undefined) {
    if (scoped.some(({ environment }) => environment.blockedOrigins?.includes(url.origin))) blocked(url.origin);
    throw new Error(`目标来源 ${url.origin} 未匹配已配置环境的 baseUrl / allowedOrigins`);
  }
  assertAllowedOrigin(url, selection.environment);
  return selection;
}

export function resolveByUrl(
  value: string | URL,
  environments: Environments,
  systems: Systems,
  explicit: ExplicitRoute = {},
) {
  const url = httpUrl(value, '目标网址');
  const selection = resolveEnvironmentByUrl(url, environments, explicit);
  const available = systems.get(selection.system);
  if (!available) throw new Error(`系统 ${selection.system} 尚未注册，请检查模块注册表`);
  const modules = [...available].filter(([id, pageModule]) => explicit.module !== undefined
    ? explicit.module === id
    : (pageModule.urlPatterns ?? []).some(pattern => matchesPath(url.pathname, pattern)));
  if (modules.length > 1) {
    throw new Error(`网址匹配多个模块 ${modules.map(([id]) => id).join('、')}，请补充 --module`);
  }
  const match = modules[0];
  if (!match) throw new Error('网址未匹配已注册模块，请补充或检查 --module');
  const [module, pageModule] = match;
  return { ...selection, module, pageModule };
}
