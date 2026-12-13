import { clipboardUrl } from '../core/clipboard.ts';
import { environmentDefaults, loadEnvironmentDefaults, loadEnvironments, resolveEnvironment } from '../core/environment.ts';
import type { Environments } from '../core/environment.ts';
import type { Environment } from '../core/module.ts';
import { resolveByUrl } from '../core/route.ts';
import { systems } from '../systems/registry.ts';
import type { CommandContext } from './args.ts';

type Values = CommandContext['values'];

function selectSystem(explicit: string | undefined, configured: string | undefined): string {
  if (explicit !== undefined) return explicit;
  const registered = [...systems.keys()];
  if (configured !== undefined) {
    if (systems.has(configured)) return configured;
    throw new Error(`_defaults.defaultSystem 指向未注册的系统 ${configured}。可选系统 ${registered.join('、')}`);
  }
  if (registered.length === 1) return registered[0]!;
  throw new Error(`请用 --system 指定系统或配置 _defaults.defaultSystem。可选系统 ${registered.join('、')}`);
}

function registeredModule(system: string, module: string | undefined) {
  const match = module ? systems.get(system)?.get(module) : undefined;
  if (!match) throw new Error(`未注册的系统或模块 ${system}/${module ?? '（缺少 --module）'}`);
  return match;
}

export async function configuredTarget(values: Values, config?: Environments) {
  config ??= await loadEnvironments(values.config);
  const system = selectSystem(values.system, config[environmentDefaults]?.defaultSystem);
  return resolveEnvironment(config, system, values.env, values.config);
}

export async function configuredModule(values: Values) {
  return registeredModule(await selectedSystem(values), values.module);
}

export async function selectedSystem(values: Values) {
  const defaults = values.system === undefined ? await loadEnvironmentDefaults(values.config) : undefined;
  return selectSystem(values.system, defaults?.defaultSystem);
}

export function attachedUrl(values: Values) {
  if (values.url !== undefined && values['url-clip']) throw new Error('--url 与 --url-clip 只能选一个');
  if (values.url === '') throw new Error('--url 不能为空');
  return values['url-clip'] ? clipboardUrl() : values.url;
}

export function attachmentOptions(values: Values, url: string | undefined, environment: Environment, exactUrlOnly?: boolean) {
  const cdpUrl = values.cdp ?? environment.cdpUrl;
  if ((values.cdp !== undefined || values.title || values.incognito || values['open-if-missing'] || values.trace) && !url) {
    throw new Error('附着参数需要 --url 或 --url-clip');
  }
  if (url && !cdpUrl) throw new Error('附着操作需要 --cdp 或环境的 cdpUrl');
  return url && cdpUrl ? {
    cdpUrl, url, title: values.title, incognito: values.incognito, environment, exactUrlOnly,
    openIfMissing: values['open-if-missing'], timeoutMs: environment.timeoutMs,
    navigationTimeoutMs: environment.navigationTimeoutMs, slowMo: environment.slowMo,
  } : undefined;
}

export async function executionTarget({ values, exactReplay }: CommandContext) {
  const url = attachedUrl(values);
  const obviousSystem = values.system ?? (systems.size === 1 ? systems.keys().next().value : undefined);
  const knownModule = !url && obviousSystem !== undefined ? registeredModule(obviousSystem, values.module) : undefined;
  const config = await loadEnvironments(values.config);
  const route = url ? resolveByUrl(url, config, systems, {
    system: values.system,
    env: values.env,
    module: values.module,
  }) : undefined;
  const system = route?.system ?? selectSystem(values.system, config[environmentDefaults]?.defaultSystem);
  const module = route?.pageModule ?? knownModule ?? registeredModule(system, values.module);
  const { env: environmentName, environment } = route ?? resolveEnvironment(config, system, values.env, values.config);
  const options = attachmentOptions(values, url, environment, exactReplay || Boolean(module.urlQuery));
  const attach = options && { ...options, patterns: module.urlPatterns };
  if (url && values.param?.length) throw new Error('--param 仅用于托管导航，附着填写请直接提供目标 URL');
  return { system, environmentName, environment, module, attach, dataFile: values.data ?? module.dataFile };
}
