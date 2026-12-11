import { loadEnvironments, resolveEnvironment } from '../../core/environment.ts';
import { clearLastRun } from '../../core/last-run.ts';
import { resolveEnvironmentByUrl } from '../../core/route.ts';
import { runScenario } from '../../core/scenario.ts';
import { scenarios, systems } from '../../systems/registry.ts';
import { attachedFlags, commaList, environmentFlags, parseParams, show } from '../args.ts';
import type { CommandContext } from '../args.ts';
import { attachedUrl, attachmentOptions, configuredTarget } from '../target.ts';

export async function executeScenario({ values, usageFor }: CommandContext, mode: 'fill' | 'seed') {
  const fillFlags = [...attachedFlags, 'open-if-missing', 'trace', 'only-empty', 'no-highlight'];
  usageFor(1, [...environmentFlags, 'scenario', 'case', 'param', 'set', 'dry-run', 'record', 'json',
    ...(mode === 'fill' ? fillFlags : [])]);
  const name = values.scenario;
  if (!name?.trim()) throw new Error('--scenario 不能为空');
  const cases = commaList(values.case, 'case_id');
  if (cases && cases.length !== 1) throw new Error('场景仅接受一个 --case');
  const params = parseParams(values.param);
  const url = attachedUrl(values);
  const config = await loadEnvironments(values.config);
  const { system, env, environment } = url
    ? resolveEnvironmentByUrl(url, config, values)
    : await configuredTarget(values, config);
  const scenario = scenarios.get(system)?.get(name);
  if (!scenario) throw new Error(`系统 ${system} 未注册场景 ${name}`);
  const modules = systems.get(system);
  const attach = attachmentOptions(values, url, environment);
  const report = await runScenario({
    name, scenario, mode, system, defaultEnv: env, environment,
    getModule: id => modules?.get(id),
    resolveEnvironment: name => resolveEnvironment(config, system, name, values.config).environment,
    caseId: cases?.[0], params, overrides: values.set, dryRun: values['dry-run'],
    attach, trace: values.trace, record: values.record, json: values.json,
    selection: values['only-empty'] ? { onlyEmpty: true } : undefined,
    noHighlight: values['no-highlight'], configFile: values.config,
    onPrepared: () => clearLastRun(),
  });
  if (values.json) show(report);
  return report.exitCode;
}
