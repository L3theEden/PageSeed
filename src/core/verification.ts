import { isDeepStrictEqual } from 'node:util';

export interface VerificationCheck {
  field: string;
  lineNo?: number;
  basis: 'workbook' | 'aggregate' | 'archive' | 'consistency' | 'structure';
  source: 'persisted' | 'archive' | 'unavailable';
  applicability: 'applicable' | 'disabled' | 'unsupported' | 'initial' | 'unknown';
  expected?: unknown;
  actual?: unknown;
  publicCount?: boolean;
}

export type Verdict = 'PASS' | 'FAIL' | 'INCOMPLETE';

// Only fixed schema paths and enumerated metadata leave the private comparison boundary.
export function verifyReadback(checks: readonly VerificationCheck[], observedAt = new Date()) {
  const aliases: unknown[] = [];
  function display(value: unknown, count?: boolean) {
    if (value === undefined) return '无证据';
    if (count === true && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
    const index = aliases.findIndex(entry => isDeepStrictEqual(entry, value));
    return '值' + (index === -1 ? aliases.push(value) : index + 1);
  }
  const rows = checks.map(({ field, lineNo, basis, source, applicability, expected, actual, publicCount }) => {
    if (!['workbook', 'aggregate', 'archive', 'consistency', 'structure'].includes(basis) ||
        !['persisted', 'archive', 'unavailable'].includes(source) ||
        !['applicable', 'disabled', 'unsupported', 'initial', 'unknown'].includes(applicability)) {
      throw new Error('验收依据、来源和适用性必须是已声明的枚举值');
    }
    if (typeof field !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(field) ||
        lineNo !== undefined && (!Number.isSafeInteger(lineNo) || lineNo <= 0)) {
      throw new Error('核验报告仅接受稳定字段键和正整数行号');
    }
    let status: Verdict | 'SKIP';
    let reason: string;
    if (applicability === 'unknown') {
      status = 'INCOMPLETE'; reason = '适用条件待确认';
    } else if (applicability !== 'applicable') {
      status = 'SKIP'; reason = '当前阶段或规则不适用';
    } else if (expected === undefined || source === 'unavailable' || actual === undefined) {
      status = 'INCOMPLETE'; reason = expected === undefined ? '缺少独立预期' : '缺少持久化读回';
    } else if (!isDeepStrictEqual(expected, actual)) {
      status = 'FAIL'; reason = '读回与预期不符';
    } else if (basis === 'structure') {
      status = 'INCOMPLETE'; reason = '仅核对结构';
    } else {
      status = 'PASS'; reason = '与独立预期一致';
    }
    return { field, lineNo, basis, source, applicability, expected: display(expected, publicCount), actual: display(actual, publicCount),
      status, reason };
  });
  const count = (status: Verdict | 'SKIP') => rows.filter(row => row.status === status).length;
  const summary = { passed: count('PASS'), failed: count('FAIL'), incomplete: count('INCOMPLETE'), skipped: count('SKIP') };
  const status: Verdict = summary.failed ? 'FAIL' : summary.incomplete || !summary.passed ? 'INCOMPLETE' : 'PASS';
  return { status, observedAt: observedAt.toISOString(), summary, rows };
}

export function verificationMarkdown(report: ReturnType<typeof verifyReadback>) {
  const { status, summary, observedAt, rows } = report;
  return [
    `# 独立验收 · ${status}`, '', observedAt, '',
    `通过 ${summary.passed}，差异 ${summary.failed}，待核实 ${summary.incomplete}，跳过 ${summary.skipped}`, '',
    '| 字段 | 行号 | 依据 | 来源 | 适用性 | 预期 | 读回 | 结论 | 原因 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(row => '| ' + [row.field, row.lineNo, row.basis, row.source, row.applicability, row.expected, row.actual,
      row.status, row.reason].join(' | ') + ' |'), '',
  ].join('\n');
}
