import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { loadWorkbook, verificationMarkdown, verifyReadback, type VerificationCheck } from '../src/core/index.ts';
import { initTemplate } from '../src/core/template.ts';

test('A16 由工作簿独立推导有效行与总量，差异优先，缺证据、仅结构和空断言不能通过', async ({}, info) => {
  const schema = { moduleId: 'aggregate', version: 1, fields: { title: 'text' },
    items: { fields: { active: 'boolean', quantity: 'number' } } } as const;
  const file = await initTemplate(info.outputPath('data.xlsx'), schema, {
    rows: [{ case_id: 'CASE', title: 'synthetic' }],
    items: [2, 3, 8].map((quantity, index) => ({ case_id: 'CASE', line_no: index + 1, active: index !== 2, quantity })),
  });
  const [data] = await loadWorkbook(file, schema);
  const active = data!.items!.filter(item => item.values.active);
  const total = active.reduce((sum, row) => sum + row.values.quantity!, 0);
  expect([active.length, total]).toEqual([2, 5]);
  const storage = info.outputPath('persisted.json');
  const aggregate = async (input: number | undefined, actual: number) => {
    await writeFile(storage, JSON.stringify({ count: 2, total: actual }));
    const persisted = JSON.parse(await readFile(storage, 'utf8'));
    const common = { source: 'persisted', applicability: 'applicable', basis: 'aggregate', publicCount: true } as const;
    return verifyReadback([
      { ...common, field: 'count', expected: active.length, actual: persisted.count },
      { ...common, field: 'total', expected: input, actual: persisted.total },
      { ...common, field: 'items.quantity', lineNo: 3, applicability: 'disabled' },
    ]);
  };
  const reports = [await aggregate(total, 5), await aggregate(total, 13), await aggregate(undefined, 5)];
  expect(reports.map(report => report.status)).toEqual(['PASS', 'FAIL', 'INCOMPLETE']);
  expect(reports[1]?.rows[1]).toMatchObject({ field: 'total', expected: 5, actual: 13, reason: '读回与预期不符' });
  expect(reports[2]?.rows[1]?.expected).toBe('无证据');
  const structural = { field: 'title', source: 'persisted', basis: 'structure', applicability: 'applicable', expected: 1, actual: 1 } as const;
  expect(verifyReadback([structural]).status).toBe('INCOMPLETE');
  expect(verifyReadback([]).status).toBe('INCOMPLETE');
  expect(verifyReadback([structural, { ...structural, actual: 0 }]).status).toBe('FAIL');
  for (const report of reports) {
    await info.attach(report.status + '.json', { contentType: 'application/json', body: JSON.stringify(report, null, 2) });
    await info.attach(report.status + '.md', { contentType: 'text/markdown', body: verificationMarkdown(report) });
  }
});

test('A16 初始化只验证适用项，完成态缺少必需证据不通过，别名保留相等性而不输出原值', async ({}, info) => {
  const secret = 'https://example.invalid/object?token=HiddenCredential';
  const other = '/private/synthetic/HiddenFile';
  const initial: VerificationCheck[] = [
    { field: 'status', source: 'persisted', basis: 'workbook', applicability: 'applicable', expected: false, actual: false },
    { field: 'members.name', lineNo: 2, source: 'persisted', basis: 'archive', applicability: 'initial', expected: secret },
  ];
  expect(verifyReadback(initial).status).toBe('PASS');
  initial[1]!.applicability = 'applicable';
  expect(verifyReadback(initial).status).toBe('INCOMPLETE');
  const result = verifyReadback([...initial, { ...initial[1]!, actual: other }, { ...initial[1]!, actual: secret }]);
  expect(result.status).toBe('FAIL');
  expect(result.rows[2]?.expected).toBe(result.rows[3]?.actual);
  expect(result.rows[2]?.expected).not.toBe(result.rows[2]?.actual);
  const markdown = verificationMarkdown(result);
  expect(markdown).toContain('FAIL');
  for (const row of result.rows) expect(markdown).toContain(row.reason);
  expect(markdown + JSON.stringify(result)).not.toMatch(/https|private|Hidden|[a-f0-9]{64}/);
  await info.attach('aliases.md', { body: markdown, contentType: 'text/markdown' });
});

test('A16 非契约来源与动态路径不能进入可分享的报告', () => {
  const check = { field: 'title', basis: 'archive', source: 'persisted', applicability: 'applicable' } as const;
  expect(() => verifyReadback([{ ...check, field: '/private/file' }])).toThrow('稳定字段键');
  expect(() => verifyReadback([{ ...check, source: 'private path' as 'persisted' }])).toThrow('枚举值');
});

test('A16 只有布尔真能公开计数，报告拒绝缺失的字段键', () => {
  const input = { field: 'count', basis: 'aggregate', source: 'persisted', applicability: 'applicable',
    expected: 93274, actual: 93274 } as const;
  const report = verifyReadback([{ ...input, publicCount: 'false' as unknown as boolean }]);
  expect(JSON.stringify(report) + verificationMarkdown(report)).not.toContain('93274');
  expect(() => verifyReadback([{ ...input, field: undefined as unknown as string }])).toThrow('稳定字段键');
});
