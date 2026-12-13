import { formatTable } from '../../core/console-table.ts';
import { cleanRuns, exportBundle, inspectRun, listRuns } from '../../core/ledger.ts';
import { show } from '../args.ts';
import type { Command } from '../args.ts';

export const ledger: Command = async ({ command, arg, values, usageFor }) => {
  usageFor(command === 'inspect' || command === 'export-bundle' ? 2 : 1,
    command === 'runs' ? ['system', 'module', 'status', 'scenario', 'scenario-run', 'limit', 'json'] : command === 'clean' ? ['older-than-days', 'apply'] :
      command === 'export-bundle' ? ['include-screenshot'] : []);
  if (command === 'runs') {
    for (const name of ['system', 'module', 'status', 'scenario', 'scenario-run'] as const) {
      if (values[name] !== undefined && !values[name].trim()) throw new Error(`--${name} 不能为空`);
    }
    const limit = values.limit === undefined ? undefined : Number(values.limit);
    if (limit !== undefined && (!/^\d+$/.test(values.limit!) || !Number.isSafeInteger(limit) || limit < 1)) {
      throw new Error('--limit 必须为正整数');
    }
    const rows = await listRuns({ system: values.system, module: values.module, status: values.status,
      scenario: values.scenario, scenarioRunId: values['scenario-run'], limit });
    if (values.json) show(rows);
    else console.log(formatTable(['运行 ID', '状态', '场景', '模块', '用例', '用例说明', '业务 ID', '独立验收', '查询'],
      rows.map(row => [row.runId, row.status, row.stepIndex === undefined ? row.scenario : `${row.scenario}#${row.stepIndex}`,
        row.module, row.caseId, row.caseName, row.businessId,
        row.status !== 'created' ? '' : row.verified === undefined ? '未声明' : row.verified ? '通过' : '未通过', row.lookup]),
      [64, 18, 48, 24, 28, 32, 26, 12, 45]));
  }
  if (command === 'inspect') show(await inspectRun(arg!));
  if (command === 'export-bundle') show(await exportBundle(arg!, values['include-screenshot'] ?? false));
  if (command === 'clean') show({
    applied: values.apply ?? false, runs: await cleanRuns(Number(values['older-than-days'] ?? '30'), values.apply ?? false),
  });
  return 0;
};
