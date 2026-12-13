import { isAbsolute, win32 } from 'node:path';
import { shellWord } from './fill-selection.ts';
import type { FieldProgress } from './module.ts';
import type { RunOptions } from './run.ts';
import { isReplayablePageUrl, urlPrivateDetails } from './route.ts';
import { detailSchemas, workbookDetailRows } from './workbook.ts';
import type { WorkbookCase } from './workbook.ts';

function localFile(file: string, label: string) {
  return isAbsolute(file) || win32.isAbsolute(file) || file.split(/[\\/]/).includes('..') ? '<' + label + '>' : file;
}

function recoveryCommand(options: RunOptions, caseId: string, fields: readonly string[]) {
  const args = ['pageseed', 'fill', '--system', options.system, '--env', options.environmentName,
    '--module', options.module.schema.moduleId, '--data', localFile(options.dataFile, '原工作簿'), '--case', caseId, '--only', fields.join(',')];
  if (options.configFile) args.push('--config', localFile(options.configFile, '原配置'));
  if (options.selection?.onlyEmpty) args.push('--only-empty');
  if (options.attach) {
    const url = new URL(options.attach.url);
    if (isReplayablePageUrl(url, options.module.urlPatterns)) args.push('--url', url.href);
    else args.push('--url-clip');
    const cdp = new URL(options.attach.cdpUrl);
    if (cdp.protocol === 'ws:' || cdp.protocol === 'wss:') {
      cdp.protocol = cdp.protocol === 'ws:' ? 'http:' : 'https:';
      cdp.pathname = '/';
    }
    args.push('--cdp', cdp.origin);
    if (options.attach.incognito) args.push('--incognito');
    const title = options.attach.title;
    if (title && !/^(?:https?:|[A-Za-z]:|\/)/i.test(title) && !/[\p{C}]/u.test(title) && !urlPrivateDetails(url, true, options.module.urlPatterns).some(detail => title.includes(detail))) {
      args.push('--title', title);
    }
  }
  return args.map(shellWord).join(' ');
}

export function recoveryProgress() {
  const completed = new Set<string>();
  const verifiedDetails = new Set<string>();
  const pending = new Map<string, FieldProgress>();
  const key = (field: string, lineNo?: number, detail?: string) => JSON.stringify([detail, lineNo, field]);
  return {
    track(progress?: FieldProgress) {
      if (!progress) return;
      const { field, lineNo, detail, stage } = progress;
      const location = key(field, lineNo, detail);
      const main = lineNo === undefined && detail === undefined;
      const verified = main ? completed : verifiedDetails;
      const completion = main ? field : location;
      pending.delete(location);
      if (stage === 'started') {
        verified.delete(completion);
        pending.set(location, progress);
      } else {
        verified.add(completion);
      }
    },
    describe(options: RunOptions, caseId: string, effective: WorkbookCase) {
      const failed = [...pending.values()].at(-1);
      const retryField = failed?.lineNo === undefined && failed?.detail === undefined ? failed?.field : undefined;
      const context = options.module.contextFields ?? [];
      const remaining = Object.keys(effective.values).filter(key => !context.includes(key) && !completed.has(key) && key !== retryField);
      const fields = retryField && !context.includes(retryField) && Object.hasOwn(effective.values, retryField) ? [retryField, ...remaining] : remaining;
      const command = fields.length ? recoveryCommand(options, caseId, fields) : undefined;
      const detailProgress = detailSchemas(options.module.schema).flatMap(detail =>
        (workbookDetailRows(effective, detail) ?? []).map(row => {
          const location = detail.isLegacyItems ? undefined : detail.key;
          const completed: string[] = [];
          const remaining: string[] = [];
          for (const field of Object.keys(row.values)) {
            if (options.module.detailContextFields?.[detail.key]?.includes(field)) continue;
            const fields = verifiedDetails.has(key(field, row.lineNo, location)) ? completed : remaining;
            fields.push(field);
          }
          return { sheet: detail.sheet, lineNo: row.lineNo, completed, remaining };
        }));
      const pendingLines = detailProgress.filter(row => row.remaining.length);
      const guidance = [
        options.attach ? '保留原页，核对记录与已填值。' : '托管重开会打开新表单，先确认目标与当前状态。',
        ...(command?.includes('<原') ? ['本机路径已隐藏，先替换原工作簿或配置占位符。'] : []),
        ...(options.overrides?.length ? ['核对临时覆写，不在命令历史保留敏感值。'] : []),
        ...(Object.keys(options.params ?? {}).length ? ['重新核对导航参数。'] : []),
        ...(command?.includes('--url-clip') ? ['核对原页后复制网址，使用 --url-clip。'] : []),
        ...(pendingLines.length ? ['明细需逐行核对，--only 不含明细。确认标识后仅补空位。'] : []),
      ];
      return { completed: [...completed].filter(key => !context.includes(key)), failed, remaining, command, guidance,
        ...(detailProgress.length && { detailProgress }) };
    },
  };
}

export function printRecovery(command: string, options: RunOptions, log: (...args: unknown[]) => void, redact: (value: string) => string) {
  if (command.includes('<原')) log('请将路径占位符替换为原工作簿或配置路径。');
  if (options.overrides?.length) log('复填时请按需重新传入原来的 --set 覆写。');
  if (Object.keys(options.params ?? {}).length) log('复填时请重新提供原来的 --param 导航参数。');
  if (command.includes('--url-clip')) log('复填前将原表单网址复制到剪贴板。');
  log(`可在确认目标表单状态后续填\n${redact(command)}`);
}
