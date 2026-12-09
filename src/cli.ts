import { parseArgs } from 'node:util';
import { launchAttachBrowser } from './core/attach.ts';
import { runDoctor } from './core/doctor.ts';
import { loadEnvironment, loadEnvironments } from './core/environment.ts';
import { cleanRuns, exportBundle, inspectRun, listRuns } from './core/ledger.ts';
import { createRedactor } from './core/redact.ts';
import { dataError, run } from './core/run.ts';
import { login } from './core/session.ts';
import { checkTemplate, initTemplate } from './core/template.ts';
import { loadWorkbook } from './core/workbook.ts';
import { scenarios, systems } from './systems/registry.ts';

const usage = `PageSeed
  list | doctor | login
  browser open [--channel chrome|msedge] [--port 9222] [--incognito] [--url <起始网址>]
  cases --module <模块> [--data <xlsx>]
  validate|fill|seed --module <模块> --case <case_id> [--data <xlsx>]
  fill --module <模块> --case <case_id> --cdp <本机端点> --url <已打开网址>
       [--title <标题片段>] [--incognito] [--open-if-missing] [--trace]
  seed --module <模块> --case A,B 或 --all
  seed --scenario <场景>
  template init --module <模块> --out <xlsx>
  template check --module <模块> [--data <xlsx>]
  runs | inspect <run_id> | clean [--older-than-days 30] [--apply]
  export-bundle <run_id> [--include-screenshot]
  scaffold system <系统> | scaffold module <系统> <模块>
可选项
  --system <系统> --env <环境> --config <文件>
  --set <字段=值>（可重复） --param <参数=值>（可重复）
  --dry-run（预览） --record（保留校验或预览记录）`;

const settings = {
  system: { type: 'string', default: 'demo' },
  env: { type: 'string', default: 'local' },
  config: { type: 'string' },
  module: { type: 'string' },
  data: { type: 'string' },
  case: { type: 'string' },
  set: { type: 'string', multiple: true },
  param: { type: 'string', multiple: true },
  'dry-run': { type: 'boolean' },
  record: { type: 'boolean' },
  cdp: { type: 'string' },
  url: { type: 'string' },
  title: { type: 'string' },
  incognito: { type: 'boolean' },
  'open-if-missing': { type: 'boolean' },
  trace: { type: 'boolean' },
  port: { type: 'string' },
  channel: { type: 'string' },
  out: { type: 'string' },
  scenario: { type: 'string' },
  all: { type: 'boolean' },
  'older-than-days': { type: 'string' },
  apply: { type: 'boolean' },
  'include-screenshot': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

function show(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

async function main(): Promise<number> {
  const { values, positionals, tokens } = parseArgs({ allowPositionals: true, options: settings, tokens: true });
  const [command, arg, target, moduleName] = positionals;
  if (!command || values.help) {
    console.log(usage);
    return 0;
  }
  function usageFor(positionalCount: number, allowed: string[]) {
    const extra = tokens.find(token => token.kind === 'option' && !allowed.includes(token.name));
    if (extra?.kind === 'option') throw new Error(`${command} 不接受 ${extra.rawName}`);
    if (positionals.length !== positionalCount) throw new Error(`${command} 参数个数有误，见 --help`);
  }
  const environmentFlags = ['system', 'env', 'config'];
  if (command === 'browser') {
    usageFor(2, ['channel', 'port', 'incognito', 'url']);
    if (arg !== 'open') throw new Error('用法为 browser open，见 --help');
    if (values.channel !== undefined && values.channel !== 'chrome' && values.channel !== 'msedge') throw new Error('--channel 仅接受 chrome 或 msedge');
    const browser = await launchAttachBrowser({
      channel: values.channel,
      port: values.port !== undefined ? Number(values.port) : undefined,
      url: values.url,
      incognito: values.incognito,
    });
    show(browser);
    if (!values.incognito) console.log('可在该浏览器中打开普通标签页，也可用 ⌘⇧N 新开无痕窗口。');
    return 0;
  }
  if (command === 'runs' || command === 'inspect' || command === 'clean' || command === 'export-bundle') {
    usageFor(command === 'inspect' || command === 'export-bundle' ? 2 : 1,
      command === 'clean' ? ['older-than-days', 'apply'] : command === 'export-bundle' ? ['include-screenshot'] : []);
    if (command === 'runs') show(await listRuns());
    if (command === 'inspect') show(await inspectRun(arg!));
    if (command === 'export-bundle') show(await exportBundle(arg!, values['include-screenshot'] ?? false));
    if (command === 'clean') show({
      applied: values.apply ?? false, runs: await cleanRuns(Number(values['older-than-days'] ?? '30'), values.apply ?? false),
    });
    return 0;
  }
  if (command === 'scaffold') {
    usageFor(arg === 'module' ? 4 : 3, []);
    if (!target || (arg !== 'system' && arg !== 'module')) throw new Error('见 scaffold system|module 的用法');
    const { scaffold } = await import('./core/scaffold.ts');
    show(await scaffold(arg, target, moduleName));
    return 0;
  }
  if (command === 'list') {
    usageFor(1, ['system', 'config']);
    const config = await loadEnvironments(values.config);
    show([...systems].filter(([id]) => !tokens.some(token => token.kind === 'option' && token.name === 'system') || id === values.system)
      .map(([system, modules]) => ({
        system,
        environments: Object.keys(config[system] ?? {}),
        modules: [...modules].map(([id, module]) => ({ id, dataFile: module.dataFile, seed: Boolean(module.seed) })),
        scenarios: [...(scenarios.get(system)?.keys() ?? [])],
      })));
    return 0;
  }
  if (command === 'doctor' || command === 'login') {
    usageFor(1, environmentFlags);
    const env = await loadEnvironment(values.config, values.system, values.env);
    if (command === 'doctor') return await runDoctor(env, values.system, values.env);
    console.log(`会话已保存并验证 ${await login(env, values.system, values.env)}`);
    return 0;
  }
  if (command !== 'template' && command !== 'cases' && command !== 'fill' && command !== 'validate' && command !== 'seed') {
    throw new Error(`未知命令 ${command}，见 --help`);
  }
  if (command === 'seed' && values.scenario) {
    usageFor(1, [...environmentFlags, 'scenario']);
    const scenario = scenarios.get(values.system)?.get(values.scenario);
    if (!scenario) throw new Error(`未注册造数场景 ${values.scenario}`);
    const environment = await loadEnvironment(values.config, values.system, values.env);
    return await scenario(async (id, caseId, overrides) => {
      const module = systems.get(values.system)?.get(id);
      if (!module?.dataFile) throw new Error(`场景模块 ${id} 缺少默认工作簿`);
      return run({ mode: 'seed', system: values.system, environmentName: values.env, environment, module, dataFile: module.dataFile, caseId, overrides });
    });
  }
  const module = values.module && systems.get(values.system)?.get(values.module);
  if (!module) throw new Error(`未注册的系统或模块 ${values.system}/${values.module ?? '（缺少 --module）'}`);
  const dataFile = values.data ?? module.dataFile;
  if (command === 'template') {
    if (arg === 'init') {
      usageFor(2, ['system', 'module', 'out']);
      if (!values.out) throw new Error('template init 需要 --out');
      console.log(`已生成模板 ${await initTemplate(values.out, module.schema)}`);
      return 0;
    }
    if (arg !== 'check' || !dataFile) throw new Error('template check 需要工作簿');
    usageFor(2, ['system', 'module', 'data']);
    const result = await checkTemplate(dataFile, module.schema);
    show(result);
    return result.compatible ? 0 : 1;
  }
  if (!dataFile) throw new Error('该模块没有默认工作簿，请提供 --data');
  const environment = await loadEnvironment(values.config, values.system, values.env);
  const caseFlags = [...environmentFlags, 'module', 'data'];
  const workbook = async () => {
    try {
      return await loadWorkbook(dataFile, module.schema, { runId: 'preview', timeZone: environment.timeZone });
    } catch (error) {
      throw new Error(dataError(error, module));
    }
  };
  if (command === 'cases') {
    usageFor(1, caseFlags);
    const rows = await workbook();
    const redactor = createRedactor(module.schema);
    for (const row of rows) redactor.collect(row);
    show(rows.map(row => redactor.redact(row)));
    return 0;
  }
  const fillFlags = ['cdp', 'url', 'title', 'incognito', 'open-if-missing', 'trace'];
  usageFor(1, [...caseFlags, 'case', 'set', 'dry-run', 'record',
    ...(command === 'fill' ? fillFlags : []),
    ...(command === 'fill' || command === 'seed' ? ['param'] : []),
    ...(command === 'seed' ? ['all'] : []),
  ]);
  if (values.all && values.case) throw new Error('--all 和 --case 只能选一个');
  if (!values.case && !values.all) throw new Error('请选择 --case');
  const caseIds = values.all ? (await workbook()).map(row => row.caseId) : values.case!.split(',').map(id => id.trim());
  if (caseIds.some(id => !id) || new Set(caseIds).size !== caseIds.length) throw new Error('case_id 不能为空或重复');
  if (command !== 'seed' && caseIds.length > 1) throw new Error('批量执行仅支持 seed');
  const cdpUrl = values.cdp ?? environment.cdpUrl;
  if ((values.cdp || values.title || values.incognito || values['open-if-missing'] || values.trace) && !values.url) {
    throw new Error('附着参数需要 --url');
  }
  if (values.url && !cdpUrl) throw new Error('附着填写需要 --cdp 或环境的 cdpUrl');
  if (values.url && values.param?.length) throw new Error('--param 仅用于托管导航，附着填写请直接提供目标 URL');
  const attach = values.url && cdpUrl ? {
    cdpUrl, url: values.url, title: values.title, incognito: values.incognito,
    openIfMissing: values['open-if-missing'], timeoutMs: environment.timeoutMs,
    navigationTimeoutMs: environment.navigationTimeoutMs, slowMo: environment.slowMo,
  } : undefined;
  const params = Object.fromEntries((values.param ?? []).map(assignment => {
    const separator = assignment.indexOf('=');
    if (separator <= 0) throw new Error('--param 的形式为 参数=值');
    return [assignment.slice(0, separator), assignment.slice(separator + 1)];
  }));
  let code = 0;
  for (const caseId of caseIds) {
    const result = await run({
      mode: command, system: values.system, environmentName: values.env,
      environment, module, dataFile, caseId, overrides: values.set, params, attach,
      dryRun: values['dry-run'], trace: values.trace, record: values.record,
    });
    if (result.exitCode === 2 || result.exitCode === 130) return result.exitCode;
    code = Math.max(code, result.exitCode);
  }
  return code;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
