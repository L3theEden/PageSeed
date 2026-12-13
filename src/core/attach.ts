import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, open, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import type { Browser, CDPSession, Page } from '@playwright/test';
import type { Environment } from './module.ts';
import { assertAllowedOrigin, dynamicSegments, isCleanHashRoute, parseRoutePath, sanitizePathSegments, urlPrivateDetails } from './route.ts';

export type DesktopBrowserChannel = 'chrome' | 'msedge';

const apps = { chrome: 'Google Chrome', msedge: 'Microsoft Edge' } as const;

export async function desktopBrowserExecutable(channel: DesktopBrowserChannel): Promise<string> {
  if (process.platform !== 'darwin') throw new Error('browser open 当前支持 macOS');
  const name = apps[channel];
  if (!name) throw new Error('浏览器通道须为 chrome 或 msedge');
  for (const directory of ['/Applications', join(homedir(), 'Applications')]) {
    const executable = join(directory, `${name}.app`, 'Contents', 'MacOS', name);
    if (await access(executable, constants.X_OK).then(() => true, () => false)) return executable;
  }
  throw new Error(`未找到 ${name}。请先安装浏览器。`);
}

export function parseCdpEndpoint(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('CDP 端点需要本机 HTTP 或 WebSocket URL，例如 http://127.0.0.1:9222');
  }
  const isHttp = ['http:', 'https:'].includes(url.protocol);
  const isSocket = ['ws:', 'wss:'].includes(url.protocol);
  if ((!isHttp && !isSocket) || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash ||
      (isHttp && url.pathname !== '/') || (isSocket && !/^\/devtools\/browser\/[^/]+$/.test(url.pathname))) {
    throw new Error('CDP 只接受回环地址的浏览器端点。请指定运行中的本机 Chrome 或 Edge。');
  }
  return url;
}

export async function probeCdpEndpoint(value: string, timeoutMs = 2500, signal?: AbortSignal): Promise<URL> {
  signal?.throwIfAborted();
  const url = parseCdpEndpoint(value);
  const version = new URL('/json/version', url);
  if (url.protocol === 'ws:') version.protocol = 'http:';
  if (url.protocol === 'wss:') version.protocol = 'https:';
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(version, {
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error('未获取到浏览器调试版本信息');
  const info = await response.json() as { webSocketDebuggerUrl?: unknown };
  if (typeof info?.webSocketDebuggerUrl !== 'string') throw new Error('浏览器未发布调试端点');
  const endpoint = parseCdpEndpoint(info.webSocketDebuggerUrl);
  const protocol = version.protocol === 'https:' ? 'wss:' : 'ws:';
  if (endpoint.protocol !== protocol || endpoint.port !== version.port ||
      (url.protocol === protocol && endpoint.pathname !== url.pathname)) {
    throw new Error('调试端点与请求的本机浏览器不一致');
  }
  endpoint.hostname = version.hostname;
  return endpoint;
}

function webUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('目标网址需要完整的 HTTP 或 HTTPS URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('目标网址需要无内嵌凭证的 HTTP 或 HTTPS URL');
  }
  return url;
}

export interface LaunchAttachOptions {
  channel?: DesktopBrowserChannel;
  port?: number;
  incognito?: boolean;
  url?: string;
}

export async function launchAttachBrowser(options: LaunchAttachOptions = {}) {
  const { channel = 'chrome', port = 9222, incognito = false, url } = options;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('浏览器调试端口须在 1024 至 65535 之间');
  const target = url ? webUrl(url).href : 'about:blank';
  const executable = await desktopBrowserExecutable(channel);
  const root = join(await realpath(process.cwd()), '.browser');
  const profileDir = join(root, `${channel}-${port}`);
  await mkdir(profileDir, { mode: 0o700, recursive: true });
  if (await realpath(profileDir) !== profileDir) throw new Error('请使用项目内独立的浏览器目录，避免目录链接');
  const cdpUrl = `http://127.0.0.1:${port}`;
  const marker = join(profileDir, 'pageseed-cdp-endpoint');
  const existing = await probeCdpEndpoint(cdpUrl, 450).catch(() => undefined);
  if (existing && (await readFile(marker, 'utf8').catch(() => '')) !== existing.pathname) {
    throw new Error(`端口 ${port} 已被另一个浏览器占用。请用 --port 选择其他端口。`);
  }

  const logPath = join(profileDir, 'pageseed-launch.log');
  const offset = await stat(logPath).then(info => info.size, () => 0);
  const log = await open(logPath, 'a+', 0o600);
  const args = [
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-address=127.0.0.1',
    `--remote-debugging-port=${port}`,
    '--new-window',
    ...(incognito ? ['--incognito'] : []),
    target,
  ];
  const child = spawn(executable, args, { detached: true, stdio: ['ignore', 'ignore', log.fd] });
  let failure: Error | undefined;
  child.on('error', error => { failure = error; });
  try {
    // Chromium forwards a second launch using the same profile and lets the launcher exit.
    if (existing) {
      for (let tick = 0; tick < 35 && child.exitCode === null && !failure; tick++) await delay(100);
      child.unref();
      if (failure || child.exitCode !== 0) throw new Error('浏览器未确认打开指定窗口', { cause: failure });
      return { cdpUrl, profileDir };
    }
    const buffer = Buffer.alloc(16_384);
    for (let tick = 0; tick < 65 && child.exitCode === null && !failure; tick++) {
      const { bytesRead } = await log.read(buffer, 0, buffer.length, offset);
      const message = buffer.toString('utf8', 0, bytesRead);
      const advertised = message.match(/DevTools listening on (ws:\/\/\S+)/)?.[1];
      if (advertised) {
        const actual = await probeCdpEndpoint(cdpUrl, 500).catch(() => undefined);
        if (actual?.pathname === parseCdpEndpoint(advertised).pathname) {
          await writeFile(marker, actual.pathname, { mode: 0o600 });
          child.unref();
          return { cdpUrl, profileDir };
        }
      }
      await delay(100);
    }
    throw new Error(`未能在端口 ${port} 启动 PageSeed 浏览器。请检查端口和本机浏览器策略。`, { cause: failure });
  } catch (error) {
    if (!existing && child.exitCode === null) child.kill('SIGTERM');
    throw error;
  } finally {
    await log.close();
  }
}

export interface AttachOptions {
  cdpUrl: string;
  url: string;
  environment?: Environment;
  title?: string;
  incognito?: boolean;
  openIfMissing?: boolean;
  timeoutMs?: number;
  navigationTimeoutMs?: number;
  slowMo?: number;
  signal?: AbortSignal;
  exactUrlOnly?: boolean;
  readOnly?: boolean;
  patterns?: readonly string[];
}

type TargetInfo = { targetId: string; type: string; title: string; url: string; browserContextId?: string };
type ContextInfo = { defaultBrowserContextId?: string; browserContextIds: string[] };
type Attachment = { browser: Browser; page: Page; disconnect: () => Promise<void> };

function contextKind(target: TargetInfo, contexts: ContextInfo) {
  if (target.browserContextId === undefined) return '未知';
  if (contexts.defaultBrowserContextId === target.browserContextId) return '普通';
  if (contexts.defaultBrowserContextId || contexts.browserContextIds.includes(target.browserContextId)) return '隐私/隔离';
  return '未知';
}

function displayTargets(targets: TargetInfo[], contexts: ContextInfo, patterns?: readonly string[]) {
  return targets.length ? targets.map(target => {
    const url = webUrl(target.url);
    const { pathname, hashPath, hashQuery } = parseRoutePath(url);
    const hidden = dynamicSegments(url, patterns);
    const details = urlPrivateDetails(url, true, patterns).sort((left, right) => right.length - left.length);
    const title = details.reduce((value, detail) => value.replaceAll(detail, '…'), target.title)
      .replace(/[\p{C}]/gu, ' ').slice(0, 100);
    const search = url.search ? '?…' : '';
    const route = sanitizePathSegments(pathname, hidden).pathname;
    const hash = hashPath === undefined ? (url.hash ? '#…' : '') :
      `#${sanitizePathSegments(hashPath, hidden).pathname}${hashQuery === undefined ? '' : '?…'}`;
    return `  - [${contextKind(target, contexts)}] ${title || '无标题'} · ${url.origin}${route}${search}${hash}`;
  }).join('\n') : '  （无同源网页）';
}

function isOrigin(targetUrl: string, desired: URL) {
  try {
    return webUrl(targetUrl).origin === desired.origin;
  } catch {
    return false;
  }
}

function matchesPrefix(target: TargetInfo, desired: URL) {
  const actual = webUrl(target.url).href;
  if (!actual.startsWith(desired.href)) return false;
  if (actual === desired.href) return true;
  const boundary = actual[desired.href.length];
  if (desired.hash.startsWith('#/')) {
    if (isCleanHashRoute(desired) && desired.hash.endsWith('/')) return true;
    return desired.hash.includes('?') ? boundary === '&' : boundary === '/' || boundary === '?';
  }
  return desired.pathname.endsWith('/') && !desired.search && !desired.hash || '/?#&'.includes(boundary ?? '');
}

async function pageTargets(session: CDPSession): Promise<TargetInfo[]> {
  const { targetInfos } = await session.send('Target.getTargets') as { targetInfos: TargetInfo[] };
  return targetInfos.filter(target => target.type === 'page');
}

async function playwrightPage(browser: Browser, target: TargetInfo): Promise<Page | undefined> {
  const pages = browser.contexts().flatMap(context => context.pages());
  for (const page of pages) {
    if (page.url() !== target.url || page.isClosed()) continue;
    const id = await page.context().newCDPSession(page).then(async session => {
      try {
        return (await session.send('Target.getTargetInfo')).targetInfo.targetId;
      } finally {
        await session.detach().catch(() => {});
      }
    }).catch(() => undefined);
    if (id === target.targetId) return page;
  }
}

async function openInContext(
  browser: Browser,
  session: CDPSession,
  contexts: ContextInfo,
  anchor: TargetInfo,
  desired: URL,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const marker = `about:blank#pageseed-${randomUUID()}`;
  let targetId: string | undefined;
  const kind = contextKind(anchor, contexts);
  if (kind === '普通' || contexts.browserContextIds.includes(anchor.browserContextId ?? '')) {
    const managedContext = kind === '普通' ? undefined : anchor.browserContextId;
    ({ targetId } = await session.send('Target.createTarget', { url: marker, browserContextId: managedContext }));
  } else {
    // Chrome cannot create a target directly in a user-opened incognito window.
    const opener = await playwrightPage(browser, anchor);
    if (!opener) throw new Error('窗口状态已变化，请先在所需窗口打开表单');
    signal?.throwIfAborted();
    await opener.evaluate(url => { window.open(url, '_blank', 'noopener'); }, marker);
  }
  const deadline = Date.now() + timeoutMs;
  do {
    signal?.throwIfAborted();
    const created = (await pageTargets(session)).find(target => target.url === marker &&
      (!targetId || target.targetId === targetId) && target.browserContextId === anchor.browserContextId);
    const page = created ? await playwrightPage(browser, created) : undefined;
    if (page) {
      signal?.throwIfAborted();
      await page.goto(desired.href, { timeout: timeoutMs, waitUntil: 'domcontentloaded' }).catch(cause => {
        throw new Error('无法打开指定表单，请检查页面地址、网络或导航超时。', { cause });
      });
      return page;
    }
    await delay(60, undefined, { signal });
  } while (Date.now() < deadline);
  throw new Error('无法在指定窗口打开新页，请在该窗口手动打开网址后再填写');
}

export async function connectAttachedPage(options: AttachOptions): Promise<Attachment> {
  const { environment, signal } = options;
  if (options.readOnly && (!environment || options.openIfMissing)) {
    throw new Error('只读附着需要已授权环境与已有标签页。');
  }
  signal?.throwIfAborted();
  const desired = webUrl(options.url);
  if (environment) assertAllowedOrigin(desired, environment);
  const timeoutMs = options.timeoutMs ?? 8_000;
  let browser: Browser;
  try {
    const endpoint = await probeCdpEndpoint(options.cdpUrl, timeoutMs, signal);
    signal?.throwIfAborted();
    browser = await chromium.connectOverCDP(endpoint.href, {
      timeout: timeoutMs, slowMo: options.slowMo, noDefaults: true, isLocal: true,
    });
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error('无法连接本机调试浏览器。请检查 --cdp，或先执行 ps browser open。', { cause: error });
  }
  // Playwright's close() on this CDP client only tears down the connection.
  let disconnecting: Promise<void> | undefined;
  const disconnect = () => disconnecting ??= browser.close();
  const cancel = () => { void disconnect().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    signal?.throwIfAborted();
    const session = await browser.newBrowserCDPSession();
    const contexts = await session.send('Target.getBrowserContexts') as ContextInfo;
    let targets = await pageTargets(session);
    if (options.incognito) {
      targets = targets.filter(target => contextKind(target, contexts) === '隐私/隔离');
    }
    const relevant = targets.filter(target => isOrigin(target.url, desired));
    const prefix = relevant.filter(target => matchesPrefix(target, desired) &&
      (!options.title || target.title.includes(options.title)));
    const exact = prefix.filter(target => webUrl(target.url).href === desired.href);
    const matches = options.exactUrlOnly || exact.length ? exact : prefix;
    if (matches.length > 1) {
      const message = '多个标签页匹配，已停止。可补充精确网址、--title 或 --incognito。';
      throw new Error(options.readOnly ? message : `${message}\n${displayTargets(matches, contexts, options.patterns)}`);
    }
    let page: Page | undefined;
    if (matches[0]) {
      page = await playwrightPage(browser, matches[0]);
      if (!page || page.url() !== matches[0].url) throw new Error('目标标签页已切换或关闭，请确认后再试');
    } else if (options.openIfMissing) {
      const candidates = relevant.length ? relevant : targets;
      const windows = new Map(candidates.filter(target => target.browserContextId).map(target => [target.browserContextId, target]));
      const anchor = windows.size === 1 ? windows.values().next().value : undefined;
      if (!anchor) throw new Error('无法确认要使用的已打开窗口。请在所需窗口中打开表单，再运行填写。');
      page = await openInContext(browser, session, contexts, anchor, desired, options.navigationTimeoutMs ?? timeoutMs, signal);
      if (environment) assertAllowedOrigin(page.url(), environment);
      if (options.title && !(await page.title()).includes(options.title)) {
        throw new Error('新页面标题与指定条件不符，已停止填写');
      }
    } else {
      const message = '未找到匹配的已打开标签页。请在浏览器中打开表单。';
      throw new Error(options.readOnly ? message : `${message}\n${displayTargets(relevant, contexts, options.patterns)}`);
    }
    signal?.throwIfAborted();
    if (environment) assertAllowedOrigin(page.url(), environment);
    const pinned = matches[0]?.url ?? desired.href;
    if (page.url() !== pinned) throw new Error('目标标签页已切换或重定向，请核对原页。');
    page.setDefaultTimeout(timeoutMs);
    page.setDefaultNavigationTimeout(options.navigationTimeoutMs ?? 15_000);
    await session.detach();
    if (!options.readOnly) await page.bringToFront();
    if (environment) assertAllowedOrigin(page.url(), environment);
    if (!isOrigin(page.url(), desired)) {
      throw new Error('目标页已切换到其他来源。请先在浏览器确认页面或完成登录。');
    }
    signal?.throwIfAborted();
    if (page.url() !== pinned) throw new Error('目标标签页已切换，请核对原页。');
    return { browser, page, disconnect };
  } catch (error) {
    await disconnect().catch(() => {});
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
