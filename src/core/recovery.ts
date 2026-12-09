import { shellWord } from './fill-selection.ts';
import type { FieldProgress } from './module.ts';
import type { RunOptions } from './run.ts';
import type { WorkbookCase } from './workbook.ts';

function recoveryCommand(options: RunOptions, caseId: string, fields: readonly string[]) {
  const args = ['pageseed', 'fill', '--system', options.system, '--env', options.environmentName,
    '--module', options.module.schema.moduleId, '--data', options.dataFile, '--case', caseId, '--only', fields.join(',')];
  if (options.configFile) args.push('--config', options.configFile);
  if (options.selection?.onlyEmpty) args.push('--only-empty');
  if (options.attach) {
    const url = new URL(options.attach.url);
    if (url.search || url.hash) args.push('--url-clip');
    else args.push('--url', url.href);
    const cdp = new URL(options.attach.cdpUrl);
    if (cdp.protocol === 'ws:' || cdp.protocol === 'wss:') {
      cdp.protocol = cdp.protocol === 'ws:' ? 'http:' : 'https:';
      cdp.pathname = '/';
    }
    args.push('--cdp', cdp.origin);
    if (options.attach.incognito) args.push('--incognito');
    if (options.attach.title && !/[\p{C}]/u.test(options.attach.title)) args.push('--title', options.attach.title);
  }
  return args.map(shellWord).join(' ');
}

export function recoveryProgress() {
  const completed = new Set<string>();
  let failed: FieldProgress | undefined;
  return {
    track(field?: FieldProgress) {
      if (field?.stage === 'started') failed = field;
      if (field?.stage === 'verified') {
        if (field.lineNo === undefined) completed.add(field.field);
        failed = undefined;
      }
    },
    describe(options: RunOptions, caseId: string, effective: WorkbookCase) {
      const retryField = failed?.lineNo === undefined ? failed?.field : undefined;
      const remaining = Object.keys(effective.values).filter(key => !completed.has(key) && key !== retryField);
      const fields = retryField && Object.hasOwn(effective.values, retryField) ? [retryField, ...remaining] : remaining;
      const command = fields.length ? recoveryCommand(options, caseId, fields) : undefined;
      return { completed: [...completed], failed, remaining, command };
    },
  };
}

export function printRecovery(command: string, options: RunOptions, log: (...args: unknown[]) => void, redact: (value: string) => string) {
  if (options.overrides?.length) log('复填时请按需重新传入原来的 --set 覆写。');
  if (Object.keys(options.params ?? {}).length) log('复填时请重新提供原来的 --param 导航参数。');
  if (command.includes('--url-clip')) log('复填前将原表单网址复制到剪贴板。');
  log(`可在确认目标表单状态后续填\n${redact(command)}`);
}
