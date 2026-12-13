import { describeModule } from '../../core/capabilities.ts';
import { formatTable } from '../../core/console-table.ts';
import { runDoctor } from '../../core/doctor.ts';
import { environmentSnippet, loadEnvironments } from '../../core/environment.ts';
import { createRedactor } from '../../core/redact.ts';
import { login } from '../../core/session.ts';
import { scenarios, systems } from '../../systems/registry.ts';
import { caseFlags, environmentFlags, show } from '../args.ts';
import type { Command } from '../args.ts';
import { readCases } from '../execution.ts';
import { configuredTarget, executionTarget } from '../target.ts';

export const list: Command = async ({ values, usageFor }) => {
  usageFor(1, ['system', 'config', 'json']);
  const config = await loadEnvironments(values.config);
  const rows = [...new Set([...systems.keys(), ...scenarios.keys()])].filter(id => !values.system || id === values.system)
    .map(id => ({
      system: id,
      environments: Object.keys(Object.hasOwn(config, id) ? config[id]! : {}),
      modules: [...(systems.get(id)?.values() ?? [])].map(describeModule),
      scenarios: [...(scenarios.get(id)?.keys() ?? [])],
    }));
  if (values.json) show(rows);
  else console.log(formatTable(['系统', '环境', '模块', '样例工作簿', 'Seed', '场景'],
    rows.flatMap(row => row.modules.length ? row.modules.map(module => [row.system, row.environments.join(', '),
      module.id, module.dataFile, module.seed ? '是' : '', row.scenarios.join(', ')]) :
      [[row.system, row.environments.join(', '), '', '', '', row.scenarios.join(', ')]])));
  return 0;
};

export const checkEnvironment: Command = async ({ command, values, usageFor }) => {
  usageFor(1, environmentFlags);
  const { environment, system, env } = await configuredTarget(values);
  if (command === 'doctor') return runDoctor(environment, system, env);
  console.log(`会话已保存并验证 ${await login(environment, system, env)}`);
  return 0;
};

export const initEnvironment: Command = async ({ arg, values, usageFor }) => {
  usageFor(2, ['system', 'env', 'base-url', 'time-zone', 'port', 'json']);
  if (arg !== 'init' || !values.system || !values.env || !values['base-url']) {
    throw new Error('用法为 env init --system <系统> --env <环境> --base-url <网址>');
  }
  const port = values.port ?? '9222';
  if (!/^\d+$/.test(port)) throw new Error('--port 必须为整数');
  show(environmentSnippet(values.system, values.env, values['base-url'], values['time-zone'] ?? 'Asia/Shanghai', Number(port)));
  if (!values.json) {
    console.error(`合并片段到 config/environments.local.json 后，运行 ps doctor --system ${values.system} --env ${values.env} 验证本机 CDP 端口。`);
  }
  return 0;
};

export const cases: Command = async context => {
  const target = await executionTarget(context);
  if (!target.dataFile) throw new Error('该模块没有默认工作簿，请提供 --data');
  context.usageFor(1, caseFlags);
  const rows = await readCases(target);
  const redactor = createRedactor(target.module.schema, undefined, target.module);
  for (const row of rows) redactor.collect(row);
  const safe = rows.map(row => redactor.redactCase(row));
  if (context.values.json) show(safe);
  else console.log(formatTable(['用例', '说明', 'Excel 行', '主表输入', '明细行'],
    safe.map(row => [row.caseId, row.caseName, row.source.row, Object.keys(row.values).length, row.items?.length ?? 0])));
  return 0;
};
