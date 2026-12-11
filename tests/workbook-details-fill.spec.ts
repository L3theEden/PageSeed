import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { fillCase } from '../src/core/fill-loop.ts';
import { selectFill } from '../src/core/fill-selection.ts';
import type { PageModule, PageValues } from '../src/core/module.ts';
import { recoveryProgress } from '../src/core/recovery.ts';
import { createRedactor, masked } from '../src/core/redact.ts';
import type { RunOptions } from '../src/core/run.ts';
import type { WorkbookCase, WorkbookItem, WorkbookSchema } from '../src/core/workbook.ts';

const schema = {
  moduleId: 'multi-detail', version: 2, fields: { title: 'text' },
  items: { fields: { shared: 'text' } },
  details: {
    members: { fields: { shared: 'text', quota: 'number' } },
    attachments: { fields: { shared: 'text', private_note: { kind: 'text', sensitive: true } } },
  },
} as const satisfies WorkbookSchema;

function row(sheet: string, lineNo: number, values: WorkbookItem['values']): WorkbookItem {
  return { lineNo, values, source: { file: 'fixture.xlsx', sheet, row: lineNo + 1 } };
}

const data: WorkbookCase = {
  caseId: 'DETAIL_001', source: { file: 'fixture.xlsx', sheet: 'data', row: 2 }, values: { title: '待填标题' },
  items: [row('items', 1, { shared: '旧明细表新值' })],
  details: {
    members: [row('members', 1, { shared: '参与人新值', quota: 7 })],
    attachments: [row('attachments', 1, { shared: '材料新值', private_note: '工作簿敏感备注' })],
  },
};

const module: PageModule = {
  schema, autoSaveNotice: '保存前无写入',
  async open() {}, async assertReady() {}, async fill() {},
};

const before: PageValues = {
  title: '保留标题', items: [{ line_no: 1, shared: '' }],
  details: {
    members: [{ line_no: 1, shared: '保留参与人', quota: 0 }],
    attachments: [{ line_no: 1, shared: '', private_note: '保留敏感备注' }],
  },
};

test('--only-empty 根据表名和行号保护已有值，主表筛选兼容原有行为', () => {
  const plan = selectFill(data, module, { onlyEmpty: true }, before);
  expect(plan.effective.values).toEqual({});
  expect(plan.effective.items).toEqual(data.items);
  expect(plan.effective.details).toEqual({ members: [], attachments: [row('attachments', 1, { shared: '材料新值' })] });
  expect(plan.protectedFields.details.get('members')?.get(1)).toEqual(new Set(['shared', 'quota']));
  expect(plan.protectedFields.details.get('attachments')?.get(1)).toEqual(new Set(['private_note']));
  expect(data.details?.members?.[0]?.values).toEqual({ shared: '参与人新值', quota: 7 });

  const draft = selectFill(data, module, { onlyEmpty: true }).effective;
  expect(draft.items).toEqual(data.items);
  expect(draft.details).toEqual(data.details);
  const only = selectFill(data, module, { only: ['title'], onlyEmpty: true }, { title: '' }).effective;
  expect(only.values).toEqual(data.values);
  expect(only.items).toBeUndefined();
  expect(only.details).toBeUndefined();
  const skipped = selectFill(data, module, { skip: ['title'] }, before).effective;
  expect(skipped.values).toEqual({});
  expect(skipped.items).toEqual(data.items);
  expect(skipped.details).toEqual(data.details);

  const updateMembers = (members: NonNullable<PageValues['items']>): PageValues => ({ ...before, details: { ...before.details, members } });
  expect(() => selectFill(data, module, { onlyEmpty: true }, { ...before, details: { attachments: [] } })).toThrow('未返回页面明细「members」');
  expect(() => selectFill(data, module, { onlyEmpty: true }, updateMembers([{ line_no: 1 }, { line_no: 1 }]))).toThrow('「members」的行号必须为唯一正整数');
  expect(() => selectFill(data, module, { onlyEmpty: true }, updateMembers([{ line_no: 1, shared: '保留参与人' }]))).toThrow('「members」未返回待填字段');
  expect(selectFill(data, module, { onlyEmpty: true }, updateMembers([])).effective.details?.members).toEqual(data.details?.members);
});

test('具名明细回读、高亮和脱敏使用正确的表与行', async ({ page }) => {
  await page.setContent(`
    <input id="title" value="保留标题">
    <input id="items-1-shared">
    <input id="members-1-shared" value="保留参与人">
    <input id="members-1-quota" type="number" value="0">
    <input id="attachments-1-shared">
    <input id="attachments-1-private_note" value="保留敏感备注">
    <div id="generated"></div>
  `);

  const location = (page: Page, field: string, lineNo?: number, detail?: string) =>
    page.locator(`#${lineNo === undefined ? field : `${detail ?? 'items'}-${lineNo}-${field}`}`);
  const highlighted: { field: string; lineNo?: number; detail?: string }[] = [];
  const module: PageModule = {
    schema, autoSaveNotice: '保存前无写入',
    async open() {}, async assertReady() {},
    async readValues(page) {
      const generated = location(page, 'private_note', 2, 'attachments');
      return {
        title: await location(page, 'title').inputValue(),
        items: [{ line_no: 1, shared: await location(page, 'shared', 1).inputValue() }],
        details: {
          members: [{ line_no: 1, shared: await location(page, 'shared', 1, 'members').inputValue(),
            quota: Number(await location(page, 'quota', 1, 'members').inputValue()) }],
          attachments: [{ line_no: 1, shared: await location(page, 'shared', 1, 'attachments').inputValue(),
            private_note: await location(page, 'private_note', 1, 'attachments').inputValue() },
          ...((await generated.count()) ? [{ line_no: 2, private_note: await generated.inputValue() }] : [])],
        },
      };
    },
    fieldLocator(page, field, lineNo, detail) {
      highlighted.push({ field, lineNo, detail });
      return location(page, field, lineNo, detail);
    },
    async fill(page, input) {
      expect(input.details?.members).toEqual([]);
      expect(input.details?.attachments?.[0]?.values).toEqual({ shared: '材料新值' });
      await location(page, 'shared', 1).fill(String(input.items?.[0]?.values.shared));
      await location(page, 'shared', 1, 'attachments').fill(String(input.details?.attachments?.[0]?.values.shared));
      await page.locator('#generated').evaluate(root => {
        const input = document.createElement('input');
        input.id = 'attachments-2-private_note';
        input.value = '联动生成敏感备注';
        root.append(input);
      });
    },
  };
  const redactor = createRedactor(schema);
  redactor.collect(data);
  const progress = new Map<string, unknown>();
  await fillCase({
    page, data, options: { mode: 'fill', module, selection: { onlyEmpty: true } },
    assertOrigin: () => {}, onSelection: () => {}, track: () => {}, redactor,
    progress: (step, detail) => { progress.set(step, redactor.redact(detail)); },
  });

  await expect(location(page, 'shared', 1, 'members')).toHaveValue('保留参与人');
  await expect(location(page, 'quota', 1, 'members')).toHaveValue('0');
  await expect(location(page, 'private_note', 1, 'attachments')).toHaveValue('保留敏感备注');
  await expect(location(page, 'shared', 1, 'attachments')).toHaveValue('材料新值');
  expect(highlighted).toEqual([
    { field: 'shared', lineNo: 1, detail: undefined },
    { field: 'shared', lineNo: 1, detail: 'attachments' },
    { field: 'private_note', lineNo: 2, detail: 'attachments' },
  ]);
  await expect(page.getByRole('status')).toContainText('联动 1 项');
  expect(progress.get('page.comparison')).toEqual(expect.arrayContaining([
    expect.objectContaining({ field: 'shared', lineNo: 1, detail: 'members', action: '跳过(已有值)', after: '保留参与人' }),
    expect.objectContaining({ field: 'shared', lineNo: 1, detail: 'attachments', action: '填写', after: '材料新值' }),
    expect.objectContaining({ field: 'private_note', lineNo: 2, detail: 'attachments', after: masked, linkedChange: true }),
  ]));
  expect(redactor.redact('工作簿敏感备注/保留敏感备注/联动生成敏感备注')).toBe(`${masked}/${masked}/${masked}`);
});

test('明细续填进度按表、行和字段分别保留，主表续填命令仍使用 --only', () => {
  const progress = recoveryProgress();
  const options: RunOptions = {
    mode: 'fill', system: 'test', environmentName: 'local', environment: {
      baseUrl: 'http://127.0.0.1', timeZone: 'UTC', manualLogin: false,
    }, module, dataFile: 'fixture.xlsx', caseId: data.caseId,
  };
  progress.track({ field: 'shared', lineNo: 1, detail: 'members', stage: 'started' });
  progress.track({ field: 'shared', lineNo: 1, detail: 'attachments', stage: 'started' });
  progress.track({ field: 'shared', lineNo: 1, detail: 'members', stage: 'verified' });
  progress.track({ field: 'shared', lineNo: 1, stage: 'verified' });
  const report = progress.describe(options, data.caseId, data);
  expect(report.command).toMatch(/--only title$/);
  expect(report.completed).toEqual([]);
  expect(report.failed).toEqual({ field: 'shared', lineNo: 1, detail: 'attachments', stage: 'started' });
  expect(report.detailProgress).toEqual([
    { sheet: 'items', lineNo: 1, completed: ['shared'], remaining: [] },
    { sheet: 'members', lineNo: 1, completed: ['shared'], remaining: ['quota'] },
    { sheet: 'attachments', lineNo: 1, completed: [], remaining: ['shared', 'private_note'] },
  ]);
  progress.track({ field: 'title', stage: 'verified' });
  expect(progress.describe(options, data.caseId, data).command).toBeUndefined();
});
