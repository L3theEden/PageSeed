import type { Environments } from './environment.ts';
import type { Environment, PageModule, UrlQuery } from './module.ts';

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

export interface ParsedRoutePath {
  pathname: string;
  hashPath?: string;
  hashQuery?: string;
  routePath: string;
}

export function parseRoutePath(value: string | URL): ParsedRoutePath {
  const { pathname, hash } = httpUrl(value, '目标网址');
  if (!hash.startsWith('#/')) return { pathname, routePath: pathname };
  const queryStart = hash.indexOf('?');
  const hashPath = queryStart === -1 ? hash.slice(1) : hash.slice(1, queryStart);
  return { pathname, hashPath, ...(queryStart !== -1 && { hashQuery: hash.slice(queryStart) }),
    routePath: `${pathname}#${hashPath}` };
}

export const staticPathSegmentPattern = /^(?:[a-z][a-z_-]{0,31}|v[0-9]{1,3})$/i;
const hashValueDelimiter = /[?=]|%(?:25)*(?:3d|3f)/i;

function decodeHashDelimiters(value: string) {
  return value.replace(/%(?:25)*3d/gi, '=').replace(/%(?:25)*3f/gi, '?').replace(/%(?:25)*26/gi, '&');
}

export function sanitizePathSegments(path: string, privateSegments: readonly string[] = []) {
  const segments = path.split('/').map(segment => !segment || !privateSegments.includes(segment) && staticPathSegmentPattern.test(segment) ? segment : undefined);
  return {
    pathname: segments.map(segment => segment ?? '…').join('/'),
    urlPattern: segments.map(segment => segment ?? '*').join('/'),
  };
}

export function isCleanHashRoute(url: URL): boolean {
  return !url.href.includes('?') && url.hash.startsWith('#/') && !hashValueDelimiter.test(url.hash);
}

export function dynamicSegments(url: URL, patterns: readonly string[] = []) {
  const route = parseRoutePath(url);
  const parts = route.routePath.split('#').map(path => path.split('/'));
  const privateParts = new Set(parts.flat().filter(part => part && !staticPathSegmentPattern.test(part)));
  for (const pattern of patterns) {
    if (!matchesUrlPattern(route, pattern)) continue;
    pattern.split('#').forEach((path, i) => {
      const segments = path.split('/');
      parts[i]!.forEach((part, j) => {
        if (part && (segments[j] === '*' || segments[j] === '**' || j >= segments.length)) privateParts.add(part);
      });
    });
  }
  return [...privateParts];
}

export function isReplayablePageUrl(url: URL, patterns?: readonly string[]): boolean {
  return (!/[?#]/.test(url.href) || isCleanHashRoute(url)) && !dynamicSegments(url, patterns).length;
}

export function urlPrivateDetails(url: URL, includePathIds = false, patterns?: readonly string[]): string[] {
  const { hashPath, hashQuery } = parseRoutePath(url);
  const details = new Set<string>();
  function remember(raw: string) {
    if (!raw) return;
    details.add(raw);
    try {
      const decoded = decodeURIComponent(raw);
      details.add(decoded);
      details.add(encodeURIComponent(decoded));
      details.add(new URLSearchParams([['', decoded]]).toString().slice(1));
    } catch {
      // Preserve malformed encodings as written so they are also removed from output.
    }
  }
  function rememberParams(raw: string) {
    if (!raw) return;
    remember(raw);
    for (const param of raw.slice(1).split('&')) {
      const equals = param.indexOf('=');
      if (equals !== -1) remember(param.slice(equals + 1));
    }
    for (const value of new URLSearchParams(raw.slice(1)).values()) remember(value);
  }
  function rememberHashParams(raw: string) {
    const normalized = decodeHashDelimiters(raw);
    for (const candidate of new Set([raw, normalized])) {
      const equals = candidate.indexOf('=');
      if (equals === -1) continue;
      const queryStart = candidate.indexOf('?');
      rememberParams(queryStart >= 0 && queryStart < equals ? candidate.slice(queryStart) : `?${candidate}`);
    }
  }

  if (includePathIds) dynamicSegments(url, patterns).forEach(remember);
  rememberParams(url.search);
  if (hashPath !== undefined) {
    remember(hashQuery ?? '');
    rememberHashParams(hashQuery ?? '');
    for (const segment of hashPath.split('/')) {
      if (hashValueDelimiter.test(segment)) remember(segment);
      if (hashValueDelimiter.test(segment)) rememberHashParams(segment);
    }
  } else {
    remember(url.hash);
    rememberHashParams(url.hash.slice(1));
  }
  return [...details];
}

function matchesPath(pathname: string, pattern: string): boolean {
  const actual = pathname.slice(1).split('/');
  const segments = pattern.slice(1).split('/');
  if (segments.some((segment, index) => segment.includes('*') && segment !== '*' &&
      (segment !== '**' || index !== segments.length - 1))) {
    throw new Error(`模块 urlPatterns 通配无效 ${pattern}`);
  }
  return segments.every((segment, index) => {
    const last = index === segments.length - 1;
    if (segment === '**') return true;
    const part = actual[index];
    const matched = segment === '*' ? Boolean(part) : part === segment;
    return matched && (!last || segments.length === actual.length);
  });
}

function matchesUrlPattern(route: ParsedRoutePath, pattern: string): boolean {
  const [pathPattern, hashPattern, extra] = pattern.split('#');
  if (!pathPattern?.startsWith('/') || /[?\\]/.test(pattern) ||
      (hashPattern !== undefined && !hashPattern.startsWith('/')) || extra !== undefined) {
    throw new Error(`模块 urlPatterns 路径无效 ${pattern}`);
  }
  const matchesOuterPath = matchesPath(route.pathname, pathPattern);
  if (hashPattern === undefined) return matchesOuterPath && route.hashPath === undefined;
  const matchesHashPath = matchesPath(route.hashPath ?? '/', hashPattern);
  return matchesOuterPath && route.hashPath !== undefined && matchesHashPath;
}

function matchesQuery(url: URL, query?: UrlQuery) {
  if (!query) return true;
  const inner = new URLSearchParams(parseRoutePath(url).hashQuery);
  return Object.entries(query).every(([key, rule]) => {
    const values = (inner.has(key) ? inner : url.searchParams).getAll(key);
    const [value] = values;
    if (value === undefined || values.some(other => other !== value)) return false;
    return typeof rule === 'string' ? value === rule :
      value.startsWith(rule.startsWith) && !rule.except?.includes(value);
  });
}

export function matchesPageUrl(value: string | URL, patterns: readonly string[], query?: UrlQuery): boolean {
  const url = httpUrl(value, '目标网址');
  const route = parseRoutePath(url);
  return patterns.some(pattern => matchesUrlPattern(route, pattern)) && matchesQuery(url, query);
}

function matchesModule(url: URL, module: PageModule, explicit: boolean) {
  return module.urlPatterns?.length ? matchesPageUrl(url, module.urlPatterns, module.urlQuery) :
    explicit && matchesQuery(url, module.urlQuery);
}

export function assertPageRoute(value: string, module: PageModule) {
  if (!matchesModule(httpUrl(value, '目标网址'), module, true)) {
    throw new Error('当前附着页面与模块路径或参数不匹配，请核对原标签页。');
  }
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
  const route = parseRoutePath(url);
  const available = systems.get(selection.system);
  if (!available) throw new Error(`系统 ${selection.system} 尚未注册，请检查模块注册表`);
  const candidates = [...available].filter(([id]) => explicit.module === undefined || explicit.module === id);
  const modules = candidates.filter(([, module]) => matchesModule(url, module, explicit.module !== undefined));
  if (modules.length > 1) {
    throw new Error(`网址匹配多个模块 ${modules.map(([id]) => id).join('、')}，请补充 --module`);
  }
  const match = modules[0];
  if (!match) {
    const keys = new Set(candidates.flatMap(([, module]) => module.urlPatterns?.some(pattern => matchesUrlPattern(route, pattern))
      ? Object.keys(module.urlQuery ?? {}) : []));
    const hint = keys.size ? `，请核对参数 ${[...keys].join('、')} 是否缺失、冲突或不符合规则` : '';
    throw new Error(`网址未匹配已注册模块，请补充或检查 --module${hint}`);
  }
  const [module, pageModule] = match;
  return { ...selection, module, pageModule };
}
