#!/usr/bin/env node
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { launchAttachBrowser } from './core/attach.ts';
import { clipboardUrl, copyBusinessId } from './core/clipboard.ts';
import { formatTable } from './core/console-table.ts';
import { runDoctor } from './core/doctor.ts';
import { loadEnvironment, loadEnvironments } from './core/environment.ts';
import { cleanRuns, exportBundle, inspectRun, listRuns } from './core/ledger.ts';
import { createRedactor } from './core/redact.ts';
import { resolveByUrl } from './core/route.ts';
import { dataError, run } from './core/run.ts';
import type { RunReport } from './core/run.ts';
import { login } from './core/session.ts';
import { checkTemplate, initTemplate } from './core/template.ts';
import { loadWorkbook } from './core/workbook.ts';
import { scenarios, systems } from './systems/registry.ts';

const invocationDir = process.cwd();
const projectRoot = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
if (basename(process.argv[1] ?? '') === 'pageseed') {
  process.chdir(projectRoot);
}

const usage = `PageSeed
  list | doctor | login
  browser open [--channel chrome|msedge] [--port 9222] [--incognito] [--url <起始网址>]
  cases --module <模块> [--data <xlsx>]
  validate|fill|seed --module <模块> --case <case_id> [--data <xlsx>]
  fill (--url <已打开网址> | --url-clip) --case <case_id> [--cdp <本机端点>]
       [--title <标题片段>] [--incognito] [--open-if-missing] [--trace] [--no-highlight]
       [--only-empty] [--only <字段列表> | --skip <字段列表>]
  capture (--url <已打开网址> | --url-clip) --case <新case_id> [--case-name <中文说明>]
          [--out <新xlsx> | --append <已有xlsx>]
  last [--case <case_id>] [--dry-run] [--only-empty]
  seed --module <模块> --case A,B 或 --all
  seed --module <模块> --case <case_id> [--copy-id]
  seed --scenario <场景>
  template init --module <模块> --out <xlsx>
  template check --module <模块> [--data <xlsx>]
  runs | inspect <run_id> | clean [--older-than-days 30] [--apply]
  export-bundle <run_id> [--include-screenshot]
  scaffold system <系统> | scaffold module <系统> <模块>
可选项
  --system <系统> --env <环境> --config <文件>
  --set <字段=值>（可重复） --param <参数=值>（可重复）
  --dry-run（预览） --record（保留校验或预览记录）
  --json（列表、预览和执行结果的机器可读输出）`;

const settings = {
  system: { type: 'string' },
  env: { type: 'string' },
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
  'url-clip': { type: 'boolean' },
  title: { type: 'string' },
  incognito: { type: 'boolean' },
  'open-if-missing': { type: 'boolean' },
  trace: { type: 'boolean' },
  'no-highlight': { type: 'boolean' },
  'only-empty': { type: 'boolean' },
  only: { type: 'string' },
  skip: { type: 'string' },
  port: { type: 'string' },
  channel: { type: 'string' },
  out: { type: 'string' },
  append: { type: 'string' },
  'case-name': { type: 'string' },
  scenario: { type: 'string' },
  all: { type: 'boolean' },
  'copy-id': { type: 'boolean' },
  'older-than-days': { type: 'string' },
  apply: { type: 'boolean' },
  'include-screenshot': { type: 'boolean' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

function show(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

function commaList(value: string | undefined, label: string) {
  if (value === undefined) return undefined;
  const list = value.split(',').map(field => field.trim());
  if (list.some(field => !field) || new Set(list).size !== list.length) {
    throw new Error(`${label} 不接受空项或重复项`);
  }
  return list;
}

async function main(args: string[], exactReplay = false): Promise<number> {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, options: settings, tokens: true });
  const [command, arg, target, moduleName] = positionals;
  if (!command || values.help) {
    console.log(usage);
    return 0;
  }
  for (const key of ['config', 'data', 'out', 'append'] as const) {
    if (values[key] === '') throw new Error(`--${key} 不能为空`);
    if (values[key] && invocationDir !== process.cwd()) values[key] = resolve(invocationDir, values[key]);
  }
  function usageFor(positionalCount: number, allowed: string[]) {
    const extra = tokens.find(token => token.kind === 'option' && !allowed.includes(token.name));
    if (extra?.kind === 'option') throw new Error(`${command} 不接受 ${extra.rawName}`);
    if (positionals.length !== positionalCount) throw new Error(`${command} 参数个数有误，见 --help`);
  }
  const environmentFlags = ['system', 'env', 'config'];
  let system = values.system ?? 'demo';
  let name = values.env ?? 'local';
  if (command === 'browser') {
    usageFor(2, ['channel', 'port', 'incognito', 'url']);
    if (arg !== 'open') throw new Error('用法为 browser open，见 --help');
    if (values.channel !== undefined && values.channel !== 'chrome' && values.channel !== 'msedge') {
      throw new Error('--channel 仅接受 chrome 或 msedge');
    }
    const browser = await launchAttachBrowser({
      channel: values.channel, port: values.port !== undefined ? Number(values.port) : undefined,
      url: values.url, incognito: values.incognito,
    });
    show(browser);
    if (!values.incognito) console.log('可在该浏览器中打开普通标签页，也可用 ⌘⇧N 新开无痕窗口。');
    return 0;
  }
  if (command === 'runs' || command === 'inspect' || command === 'clean' || command === 'export-bundle') {
    usageFor(command === 'inspect' || command === 'export-bundle' ? 2 : 1,
      command === 'runs' ? ['json'] : command === 'clean' ? ['older-than-days', 'apply'] :
        command === 'export-bundle' ? ['include-screenshot'] : []);
    if (command === 'runs') {
      const rows = await listRuns();
      if (values.json) show(rows);
      else console.log(formatTable(['运行 ID', '状态', '模块', '用例', '用例说明', '业务 ID', '查询'],
        rows.map(row => [row.runId, row.status, row.module, row.caseId, row.caseName, row.businessId, row.lookup]),
        [64, 18, 24, 28, 32, 26, 45]));
    }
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
    usageFor(1, ['system', 'config', 'json']);
    const config = await loadEnvironments(values.config);
    const rows = [...systems].filter(([id]) => !values.system || id === values.system)
      .map(([id, modules]) => ({
        system: id,
        environments: Object.keys(config[id] ?? {}),
        modules: [...modules].map(([id, module]) => ({ id, dataFile: module.dataFile, seed: Boolean(module.seed) })),
        scenarios: [...(scenarios.get(id)?.keys() ?? [])],
      }));
    if (values.json) show(rows);
    else console.log(formatTable(['系统', '环境', '模块', '样例工作簿', 'Seed', '场景'],
      rows.flatMap(row => row.modules.map(module => [row.system, row.environments.join(', '),
        module.id, module.dataFile, module.seed ? '是' : '', row.scenarios.join(', ')]))));
    return 0;
  }
  if (command === 'doctor' || command === 'login') {
    usageFor(1, environmentFlags);
    const env = await loadEnvironment(values.config, system, name);
    if (command === 'doctor') return await runDoctor(env, system, name);
    console.log(`会话已保存并验证 ${await login(env, system, name)}`);
    return 0;
  }
  if (command === 'last') {
    usageFor(1, ['case', 'dry-run', 'only-empty', 'json']);
    const { readLastRun } = await import('./core/last-run.ts');
    const last = await readLastRun();
    if (values['only-empty'] && last.mode !== 'fill') throw new Error('上次操作是 Seed，不能使用 --only-empty');
    const replay = [last.mode, '--system', last.system, '--env', last.env,
      '--module', last.module, '--data', last.dataFile, '--case', values.case ?? last.caseId];
    if (last.config) replay.push('--config', last.config);
    if (last.url) replay.push('--url', last.url);
    if (last.cdpUrl) replay.push('--cdp', last.cdpUrl);
    if (last.incognito) replay.push('--incognito');
    for (const flag of ['dry-run', 'only-empty', 'json'] as const) {
      if (values[flag]) replay.push(`--${flag}`);
    }
    return main(replay, true);
  }
  if (command !== 'template' && command !== 'cases' && command !== 'capture' &&
    command !== 'fill' && command !== 'validate' && command !== 'seed') {
    throw new Error(`未知命令 ${command}，见 --help`);
  }
  const reports: RunReport[] = [];
  const reportOptions = { json: values.json, onReport: values.json ? (report: RunReport) => reports.push(report) : undefined };
  function reportExit(exitCode: number) {
    if (values.json) show({ exitCode, runs: reports });
    return exitCode;
  }
  if (command === 'seed' && values.scenario) {
    usageFor(1, [...environmentFlags, 'scenario', 'json']);
    const scenario = scenarios.get(system)?.get(values.scenario);
    if (!scenario) throw new Error(`未注册造数场景 ${values.scenario}`);
    const environment = await loadEnvironment(values.config, system, name);
    return reportExit(await scenario(async (id, caseId, overrides) => {
      const module = systems.get(system)?.get(id);
      if (!module?.dataFile) throw new Error(`场景模块 ${id} 缺少默认工作簿`);
      const { clearLastRun } = await import('./core/last-run.ts');
      return run({ mode: 'seed', system, environmentName: name, environment, module,
        dataFile: module.dataFile, caseId, overrides, ...reportOptions,
        onPrepared: () => clearLastRun(),
      });
    }));
  }
  const attachedFlags = ['cdp', 'url', 'url-clip', 'title', 'incognito'];
  const caseFlags = [...environmentFlags, 'module', 'data', 'json'];
  if (command === 'capture') usageFor(1, [...environmentFlags, 'module', 'case', 'case-name', 'out', 'append', ...attachedFlags]);
  if (command === 'fill' || command === 'validate' || command === 'seed') {
    usageFor(1, [...caseFlags, 'case', 'set', 'dry-run', 'record',
      ...(command === 'fill' ? [...attachedFlags, 'open-if-missing', 'trace', 'only', 'skip', 'only-empty', 'no-highlight'] : []),
      ...(command === 'fill' || command === 'seed' ? ['param'] : []),
      ...(command === 'seed' ? ['all', 'copy-id'] : []),
    ]);
  }
  if (values.url !== undefined && values['url-clip']) throw new Error('--url 与 --url-clip 只能选一个');
  if (values.url === '') throw new Error('--url 不能为空');
  const url = values['url-clip'] ? clipboardUrl() : values.url;
  const route = url ? resolveByUrl(url, await loadEnvironments(values.config), systems,
    { system: values.system, env: values.env, module: values.module }) : undefined;
  system = route?.system ?? system;
  name = route?.env ?? name;
  const module = route?.pageModule ?? (values.module ? systems.get(system)?.get(values.module) : undefined);
  if (!module) throw new Error(`未注册的系统或模块 ${system}/${values.module ?? '（缺少 --module）'}`);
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
  const environment = route?.environment ?? await loadEnvironment(values.config, system, name);
  const cdpUrl = values.cdp ?? environment.cdpUrl;
  if ((values.cdp !== undefined || values.title || values.incognito || values['open-if-missing'] || values.trace) && !url) {
    throw new Error('附着参数需要 --url 或 --url-clip');
  }
  if (url && !cdpUrl) throw new Error('附着操作需要 --cdp 或环境的 cdpUrl');
  if (url && values.param?.length) throw new Error('--param 仅用于托管导航，附着填写请直接提供目标 URL');
  const attach = url && cdpUrl ? {
    cdpUrl, url, title: values.title, incognito: values.incognito, environment, exactUrlOnly: exactReplay,
    openIfMissing: values['open-if-missing'], timeoutMs: environment.timeoutMs,
    navigationTimeoutMs: environment.navigationTimeoutMs, slowMo: environment.slowMo,
  } : undefined;
  if (command === 'capture') {
    if (!attach || !values.case) throw new Error('capture 需要目标网址和 --case <新case_id>');
    if (values.case.includes(',')) throw new Error('capture 的 --case 必须是不含逗号的单个用例标识');
    const { capture } = await import('./core/capture.ts');
    show(await capture({ module, environment, attach, caseId: values.case, caseName: values['case-name'],
      out: values.out, append: values.append }));
    return 0;
  }
  if (!dataFile) throw new Error('该模块没有默认工作簿，请提供 --data');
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
    const safe = rows.map(row => redactor.redact(row));
    if (values.json) show(safe);
    else console.log(formatTable(['用例', '说明', 'Excel 行', '主表输入', '明细行'],
      safe.map(row => [row.caseId, row.caseName, row.source.row, Object.keys(row.values).length, row.items?.length ?? 0])));
    return 0;
  }
  if (values.all && values.case !== undefined) throw new Error('--all 和 --case 只能选一个');
  if (values.case === undefined && !values.all) throw new Error('请选择 --case');
  const caseIds = values.all ? (await workbook()).map(row => row.caseId) : commaList(values.case, 'case_id')!;
  if (command !== 'seed' && caseIds.length > 1) throw new Error('批量执行仅支持 seed');
  if (values['copy-id'] && (caseIds.length !== 1 || values.all || values['dry-run'])) {
    throw new Error('--copy-id 仅支持实际执行的单条 Seed');
  }
  const params = Object.fromEntries((values.param ?? []).map(assignment => {
    const separator = assignment.indexOf('=');
    if (separator <= 0) throw new Error('--param 的形式为 参数=值');
    return [assignment.slice(0, separator), assignment.slice(separator + 1)];
  }));
  const only = commaList(values.only, '--only');
  const skip = commaList(values.skip, '--skip');
  const selection = only || skip || values['only-empty'] ? { only, skip, onlyEmpty: values['only-empty'] } : undefined;
  const { clearLastRun, writeLastRun } = await import('./core/last-run.ts');
  let code = 0;
  for (const caseId of caseIds) {
    const result = await run({
      mode: command, system, environmentName: name,
      environment, module, dataFile, caseId, overrides: values.set, params, attach, ...reportOptions,
      dryRun: values['dry-run'], trace: values.trace, record: values.record, selection,
      noHighlight: values['no-highlight'], configFile: values.config,
      onPrepared: command === 'validate' ? undefined : async (prepared, attachedUrl) => {
        if (values.param?.length || (attach && (!attachedUrl || attach.title))) return clearLastRun();
        await writeLastRun({ mode: command, system, env: name, module: module.schema.moduleId, dataFile: resolve(dataFile),
          caseId: prepared, config: values.config && resolve(values.config), url: attachedUrl, cdpUrl: attach?.cdpUrl,
          incognito: attach?.incognito });
      },
    });
    if (values['copy-id'] && result.outcome?.status === 'created') {
      try {
        copyBusinessId(result.outcome.businessId);
        (values.json ? console.error : console.log)('已将业务 ID 复制到剪贴板。');
      } catch {
        console.error('记录已创建，复制业务 ID 到剪贴板失败，可从运行记录中读取。');
      }
    }
    if (result.exitCode === 2 || result.exitCode === 130) return reportExit(result.exitCode);
    code = Math.max(code, result.exitCode);
  }
  return reportExit(code);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (process.argv.includes('--json')) show({ exitCode: 1, error: message });
  else console.error(message);
  process.exitCode = 1;
}
