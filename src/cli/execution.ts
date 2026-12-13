import { resolve } from 'node:path';
import { copyBusinessId } from '../core/clipboard.ts';
import { clearLastRun, writeLastRun } from '../core/last-run.ts';
import { dataError, run } from '../core/run.ts';
import type { RunReport } from '../core/run.ts';
import { loadWorkbook } from '../core/workbook.ts';
import { commaList, parseParams, show } from './args.ts';
import type { CommandContext } from './args.ts';
import { executionTarget } from './target.ts';

export function executionReport(json: boolean | undefined) {
  const runs: RunReport[] = [];
  return {
    options: { json, onReport: json ? (report: RunReport) => { runs.push(report); } : undefined },
    finish(exitCode: number) {
      if (json) show({ exitCode, runs });
      return exitCode;
    },
  };
}

export async function readCases({ dataFile, module, environment }: Awaited<ReturnType<typeof executionTarget>>) {
  if (!dataFile) throw new Error('该模块没有默认工作簿，请提供 --data');
  try {
    return await loadWorkbook(dataFile, module.schema, { runId: 'preview', timeZone: environment.timeZone });
  } catch (error) {
    throw new Error(dataError(error, module));
  }
}

export async function executeCases(context: CommandContext, mode: 'fill' | 'validate' | 'seed') {
  const { values } = context;
  const target = await executionTarget(context);
  const { system, environmentName, environment, module, dataFile, attach } = target;
  if (!dataFile) throw new Error('该模块没有默认工作簿，请提供 --data');
  if (values.all && values.case !== undefined) throw new Error('--all 和 --case 只能选一个');
  if (values.case === undefined && !values.all) throw new Error('请选择 --case');
  const caseIds = values.all ? (await readCases(target)).map(row => row.caseId) : commaList(values.case, 'case_id')!;
  if (mode !== 'seed' && caseIds.length > 1) throw new Error('批量执行仅支持 seed');
  if (values['copy-id'] && (caseIds.length !== 1 || values.all || values['dry-run'])) {
    throw new Error('--copy-id 仅支持实际执行的单条 Seed');
  }
  const params = parseParams(values.param);
  const only = commaList(values.only, '--only');
  const skip = commaList(values.skip, '--skip');
  const selection = only || skip || values['only-empty'] ? { only, skip, onlyEmpty: values['only-empty'] } : undefined;
  const report = executionReport(values.json);
  let code = 0;
  const rememberTarget = async (prepared: string, attachedUrl?: string) => {
    if (mode === 'validate') return;
    if (values.param?.length || (attach && (!attachedUrl || attach.title))) return clearLastRun();
    await writeLastRun({
      mode, system, env: environmentName, module: module.schema.moduleId, dataFile: resolve(dataFile),
      caseId: prepared, config: values.config && resolve(values.config), url: attachedUrl,
      cdpUrl: attach?.cdpUrl, incognito: attach?.incognito,
    });
  };
  for (const caseId of caseIds) {
    const result = await run({
      mode, system, environmentName, environment, module, dataFile, caseId,
      overrides: values.set, params, attach, ...report.options,
      dryRun: values['dry-run'], trace: values.trace, record: values.record, selection,
      noHighlight: values['no-highlight'], configFile: values.config,
      // Do not leave a replayable Seed handle while a submission is pending.
      onPrepared: mode === 'seed' ? () => clearLastRun() : rememberTarget,
    });
    if (result.outcome?.status === 'created' && result.outcome.verified === false) return report.finish(1);
    if (mode === 'seed' && caseIds.length === 1 && !values.all && result.outcome?.status === 'created') {
      await rememberTarget(caseId).catch(() => console.error('已创建记录，快捷复跑入口未保存，请核对台账。'));
    }
    if (values['copy-id'] && result.outcome?.status === 'created') {
      try {
        copyBusinessId(result.outcome.businessId);
        (values.json ? console.error : console.log)('已将业务 ID 复制到剪贴板。');
      } catch {
        console.error('记录已创建，复制业务 ID 到剪贴板失败，可从运行记录中读取。');
      }
    }
    if (result.exitCode === 2 || result.exitCode === 130) return report.finish(result.exitCode);
    code = Math.max(code, result.exitCode);
  }
  return report.finish(code);
}
