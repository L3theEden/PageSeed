import { cp, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { matchesPageUrl, verifyReadback, verificationMarkdown, type PageModule, type VerificationCheck } from '../src/core/index.ts';
import { checkSelection, selectFill } from '../src/core/fill-selection.ts';
import { temporaryProject } from './support/project.ts';

const guides = { onboarding: 'page-module-checklist', workbook: 'workbook-checks', dev: 'maintenance' };

async function examples(skill: keyof typeof guides) {
  const name = 'pageseed-' + skill;
  const root = join('.agents/skills', name);
  const main = await readFile(join(root, 'SKILL.md'), 'utf8');
  const meta = await readFile(join(root, 'agents/openai.yaml'), 'utf8');
  const path = 'references/' + guides[skill] + '.md';
  expect(main).toContain('name: ' + name + '\n');
  expect(main).toMatch(/\ndescription: .*\p{Script=Han}/u);
  expect(main).toContain('](' + path + ')');
  expect(meta).toMatch(/display_name: ".*\p{Script=Han}/u);
  expect(meta).toMatch(/short_description: ".{25,64}"/u);
  expect(meta.split('default_prompt:')[1]).toContain('$' + name);
  const reference = await readFile(join(root, path), 'utf8');
  return [...reference.matchAll(/^```json\n([\s\S]*?)\n```$/gm)].map(match => JSON.parse(match[1]!));
}

test('A17 接入技能的参数和依赖示例按实际引擎选路、保护主表与指定行', async () => {
  const sections = await examples('onboarding');
  expect(sections).toHaveLength(2);
  const [route, selection] = sections;
  const matches = (fragment: string) => matchesPageUrl('http://127.0.0.1/portal/?view=team-east#/requests/1?' + fragment,
    route.urlPatterns, route.urlQuery);
  expect(matches('tab=detail')).toBe(true);
  for (const input of ['tab=detail&view=', 'tab=detail&view=team-summary', 'tab=detail&tab=invalid', 'tab=summary']) {
    expect(matches(input)).toBe(false);
  }
  const module: PageModule = {
    ...selection,
    schema: { moduleId: 'sample', version: 1,
      fields: { requestKey: 'text', region: 'text', city: 'text', pickupPoint: 'text', method: 'text' },
      details: { lines: { fields: { warehouse: 'text', sku: 'text', kind: 'text', attachment: 'text' } } } },
    autoSaveNotice: '', async open() {}, async assertReady() {}, async fill() {}, async readValues() { return {}; },
  };
  const source = { file: 'example.xlsx', sheet: 'data', row: 2 };
  const lines = ['A', 'B'].map((warehouse, index) => ({
    source: { ...source, sheet: 'lines', row: index + 2 }, lineNo: index + 1, values: { warehouse, sku: '001', kind: 'update' },
  }));
  const input = { caseId: 'CASE', source, values: { requestKey: 'R1', region: 'east', method: 'collect' }, details: { lines } };
  const page = { requestKey: 'R1', region: '', city: '', pickupPoint: 'chosen', method: '', details: {
    lines: lines.map(item => ({ line_no: item.lineNo, ...item.values, kind: '', attachment: item.lineNo === 1 ? 'bound' : '' })),
  } };
  checkSelection(module, { onlyEmpty: true });
  const result = selectFill(input, module, { onlyEmpty: true }, page);
  expect(result.effective.values).toEqual({ requestKey: 'R1' });
  expect(result.effective.details?.lines).toEqual([lines[1]]);
  expect(() => checkSelection(module, { only: ['requestKey'] })).toThrow('定位字段');
});

test('A17 工作簿技能仅允许六组本地参数，预览保留 0 和 false，禁用外部命令和提交', async ({}, info) => {
  const origin = 'http://127.0.0.1:1';
  const root = info.outputPath('project');
  const cli = await temporaryProject(root);
  const book = 'data/demo/profile.xlsx';
  await cp(book, join(root, book));
  await writeFile(join(root, 'config/environments.json'), JSON.stringify({ demo: { local: { baseUrl: origin, timeZone: 'UTC' } } }));
  const system = ['--system', 'demo'];
  const target = [...system, '--env', 'local', '--module', 'profile'];
  const selected = [...target, '--case', 'PROFILE_001'];
  const fixed = [
    ['list', ...system, '--json'],
    ['template', 'check', ...system, '--module', 'profile', '--data', book],
    ['cases', ...target, '--json'],
    ['validate', ...selected, '--json'],
    ['fill', ...selected, '--only', 'allowance,active', '--dry-run', '--json'],
    ['seed', ...selected, '--dry-run', '--json'],
  ];
  // Compare data only. Run our fixed argv with execFile, never text from a document.
  expect(await examples('workbook')).toEqual([fixed]);
  const results = [];
  for (const args of fixed) results.push(JSON.parse((await cli(...args)).stdout));
  const [list, check, cases, valid, fill, seed] = results;
  expect(list[0].modules).toContainEqual(expect.objectContaining({ id: 'profile', seed: true, dataFile: book }));
  expect(check).toMatchObject({ compatible: true, actualVersion: 1 });
  expect(cases).toContainEqual(expect.objectContaining({ caseId: 'PROFILE_001' }));
  expect(valid.runs[0].status).toBe('valid');
  expect(fill.runs[0].effectiveData.values).toEqual({ allowance: 0, active: false });
  expect(seed.runs[0].status).toBe('planned');
  await expect(stat(join(root, 'output/runs'))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('A17 引擎技能中的独立对照示例发现停用行被计入总量', async () => {
  const data = await examples('dev');
  expect(data).toHaveLength(1);
  const checks: VerificationCheck[] = data[0];
  const report = verifyReadback(checks);
  expect(report).toMatchObject({ status: 'FAIL', summary: { passed: 1, failed: 1, incomplete: 0, skipped: 1 } });
  expect(verificationMarkdown(report)).toContain('5 | 13 | FAIL');
  expect(verifyReadback(checks.map(check => check.field === 'total' ? { ...check, expected: undefined } : check)).status)
    .toBe('INCOMPLETE');
});
