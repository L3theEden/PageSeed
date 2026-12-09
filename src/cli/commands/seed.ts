import { clearLastRun } from '../../core/last-run.ts';
import { run } from '../../core/run.ts';
import { scenarios, systems } from '../../systems/registry.ts';
import { caseFlags, environmentFlags } from '../args.ts';
import type { Command } from '../args.ts';
import { executeCases, executionReport } from '../execution.ts';
import { configuredTarget, selectedSystem } from '../target.ts';

export const seed: Command = async context => {
  const { values, usageFor } = context;
  if (!values.scenario) {
    usageFor(1, [...caseFlags, 'case', 'set', 'dry-run', 'record', 'param', 'all', 'copy-id']);
    return executeCases(context, 'seed');
  }
  usageFor(1, [...environmentFlags, 'scenario', 'json']);
  const system = await selectedSystem(values);
  const scenario = scenarios.get(system)?.get(values.scenario);
  if (!scenario) throw new Error(`未注册造数场景 ${values.scenario}`);
  const { env: environmentName, environment } = await configuredTarget({ ...values, system });
  const report = executionReport(values.json);
  return report.finish(await scenario(async (id, caseId, overrides) => {
    const module = systems.get(system)?.get(id);
    if (!module?.dataFile) throw new Error(`场景模块 ${id} 缺少默认工作簿`);
    return run({
      mode: 'seed', system, environmentName, environment, module, dataFile: module.dataFile, caseId, overrides,
      ...report.options, onPrepared: () => clearLastRun(),
    });
  }));
};
