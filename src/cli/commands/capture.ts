import { attachedFlags, environmentFlags, show } from '../args.ts';
import type { Command } from '../args.ts';
import { executionTarget } from '../target.ts';

export const capture: Command = async context => {
  const { values, usageFor } = context;
  usageFor(1, [...environmentFlags, 'module', 'case', 'case-name', 'out', 'append', ...attachedFlags]);
  const { module, environment, attach } = await executionTarget(context);
  if (!attach || !values.case) throw new Error('capture 需要目标网址和 --case <新case_id>');
  if (values.case.includes(',')) throw new Error('capture 的 --case 必须是不含逗号的单个用例标识');
  const { capture: capturePage } = await import('../../core/capture.ts');
  show(await capturePage({
    module, environment, attach, caseId: values.case, caseName: values['case-name'],
    out: values.out, append: values.append,
  }));
  return 0;
};
