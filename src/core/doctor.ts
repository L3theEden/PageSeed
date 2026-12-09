import { readFile, stat } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { probeCdpEndpoint } from './attach.ts';
import { contextOptions, launchOptions, LoginRequiredError, navigate } from './environment.ts';
import type { Environment } from './module.ts';

async function storageProblem(path: string): Promise<string | undefined> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return '会话路径不是文件';
    if ((info.mode & 0o077) !== 0) return '会话文件权限过宽，请运行 ps login 刷新为 0600';
    const state: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (typeof state !== 'object' || state === null ||
        !('cookies' in state) || !Array.isArray(state.cookies) ||
        !('origins' in state) || !Array.isArray(state.origins)) return '会话文件格式无效';
  } catch {
    return '会话文件不存在、不可读或格式无效';
  }
}

export async function runDoctor(env: Environment, system: string, name: string): Promise<number> {
  console.log(`配置 ${system}/${name}（${env.timeZone}${env.role ? `，角色 ${env.role}` : ''}）`);
  let failed = false;
  const check = (label: string, ok: boolean, details: string) => {
    failed ||= !ok;
    console.log(`[${ok ? '通过' : '需处理'}] ${label} ${details}`);
  };

  const nodeMajor = Number(process.versions.node.split('.', 1)[0]);
  check('Node.js', nodeMajor >= 24, `${process.versions.node}，要求 24+`);
  if (env.cdpUrl) {
    try {
      await probeCdpEndpoint(env.cdpUrl);
      check('CDP', true, '已找到本机调试端点');
    } catch {
      check('CDP', false, '调试端点不可用，请检查配置或运行 ps browser open');
    }
  } else {
    console.log('[跳过] CDP 未配置，使用托管浏览器即可继续');
  }

  const authIssue = env.storageState ? await storageProblem(env.storageState) : undefined;
  if (env.storageState) check('会话文件', !authIssue, authIssue ?? '格式和权限有效');
  else console.log('[提示] 会话文件尚未保存，可按环境要求使用 ps login 或人工登录');

  const browserLabel = env.channel ?? 'Playwright Chromium';
  const browser = await chromium.launch({ ...launchOptions(env, true), timeout: env.timeoutMs ?? 8_000 })
    .catch(() => undefined);
  check('浏览器', Boolean(browser), browser ? `${browserLabel} ${browser.version()}` : `${browserLabel} 无法启动，请检查安装和运行配置`);
  if (!browser) return 1;
  try {
    const options = contextOptions(env);
    const context = await browser.newContext(authIssue ? { ...options, storageState: undefined } : options);
    const page = await context.newPage();
    const target = new URL(env.loginCheckUrl ?? env.baseUrl, env.baseUrl);
    await navigate(page, target.href, env);
    check('目标环境', true, '页面可达');
    if (env.storageState && env.loginCheckUrl && !authIssue) check('会话复用', true, '已打开配置的核验页面');
  } catch (error) {
    if (error instanceof LoginRequiredError) {
      check('目标环境', true, '可达，显示登录入口');
      check('会话复用', false, '请运行 ps login 刷新会话或选择手动登录配置');
    } else {
      check('目标环境', false, '无法打开页面，请检查网络、代理、证书及环境配置');
    }
  } finally {
    await browser.close();
  }
  return failed ? 1 : 0;
}
