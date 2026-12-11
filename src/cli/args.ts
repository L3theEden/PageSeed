import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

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
  probe (--url <已打开网址> | --url-clip) [--cdp <本机端点>] [--incognito] [--scope <css>] [--json]
        [--no-frames] [--save <本次快照.json>] [--diff <基线快照.json>]
  last [--case <case_id>] [--dry-run] [--only-empty]
  env init --system <系统> --env <环境> --base-url <网址> [--time-zone <时区>] [--port 9222]
  seed --module <模块> --case A,B 或 --all
  seed --module <模块> --case <case_id> [--copy-id]
  fill|seed --scenario <场景> [--case <case_id>] [--param <参数=值>] [--set <字段=值>]
  fill --scenario <场景> [--url <已打开网址> | --url-clip] [--cdp <本机端点>] [--only-empty]
  template init --module <模块> --out <xlsx>
  template check --module <模块> [--data <xlsx>]
  template upgrade --module <模块> --from <旧xlsx> --out <新xlsx>
  runs [--system <系统>] [--module <模块>] [--status <状态>] [--scenario <场景>] [--scenario-run <场景运行ID>] [--limit <数量>]
  inspect <run_id> | clean [--older-than-days 30] [--apply]
  export-bundle <run_id> [--include-screenshot]
  scaffold system <系统> | scaffold module <系统> <模块> | scaffold scenario <系统> <场景>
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
  'base-url': { type: 'string' },
  'time-zone': { type: 'string' },
  channel: { type: 'string' },
  out: { type: 'string' },
  from: { type: 'string' },
  scope: { type: 'string' },
  'no-frames': { type: 'boolean' },
  save: { type: 'string' },
  diff: { type: 'string' },
  status: { type: 'string' },
  limit: { type: 'string' },
  append: { type: 'string' },
  'case-name': { type: 'string' },
  scenario: { type: 'string' },
  'scenario-run': { type: 'string' },
  all: { type: 'boolean' },
  'copy-id': { type: 'boolean' },
  'older-than-days': { type: 'string' },
  apply: { type: 'boolean' },
  'include-screenshot': { type: 'boolean' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

export function show(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

export function commaList(value: string | undefined, label: string) {
  if (value === undefined) return undefined;
  const list = value.split(',').map(field => field.trim());
  if (list.some(field => !field) || new Set(list).size !== list.length) {
    throw new Error(`${label} 不接受空项或重复项`);
  }
  return list;
}

export function parseParams(assignments: readonly string[] = []): Readonly<Record<string, string>> {
  return Object.fromEntries(assignments.map(assignment => {
    const separator = assignment.indexOf('=');
    if (separator <= 0) throw new Error('--param 的形式为 参数=值');
    return [assignment.slice(0, separator), assignment.slice(separator + 1)];
  }));
}

export const environmentFlags = ['system', 'env', 'config'];
export const caseFlags = [...environmentFlags, 'module', 'data', 'json'];
export const attachedFlags = ['cdp', 'url', 'url-clip', 'title', 'incognito'];

export function parseCommand(args: string[], invocationDir: string, exactReplay: boolean) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, options: settings, tokens: true });
  const [command, arg, target, moduleName] = positionals;
  if (!command || values.help) {
    console.log(usage);
    return;
  }
  for (const key of ['config', 'data', 'out', 'append', 'from', 'save', 'diff'] as const) {
    if (values[key] === '') throw new Error(`--${key} 不能为空`);
    if (values[key] && invocationDir !== process.cwd()) values[key] = resolve(invocationDir, values[key]);
  }
  function usageFor(positionalCount: number, allowed: readonly string[]) {
    const extra = tokens.find(token => token.kind === 'option' && !allowed.includes(token.name));
    if (extra?.kind === 'option') throw new Error(`${command} 不接受 ${extra.rawName}`);
    if (positionals.length !== positionalCount) throw new Error(`${command} 参数个数有误，见 --help`);
  }
  return { command, arg, target, moduleName, values, usageFor, exactReplay };
}

export type CommandContext = NonNullable<ReturnType<typeof parseCommand>>;
export type Command = (context: CommandContext) => Promise<number>;
