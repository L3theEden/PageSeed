import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import {
  checkBinding, loadWorkbook, openCheckpoint, readMaterial, type CheckpointTarget, type MaterialBinding, type SeedBasis,
} from '../src/core/index.ts';
import { initTemplate } from '../src/core/template.ts';
import { actionCounts } from './support/project.ts';

const target: CheckpointTarget = {
  system: 'test', environment: 'local', module: 'example', businessKey: 'private-stable-target', identity: 'local-role',
  actions: ['upload', 'save', 'submit'], limit: 2,
};
const basis = { runId: 'first-run', now: '2026-12-12T15:59:00Z', timeZone: 'Asia/Shanghai' };
const original = { directory: '', target, basis, dryRun: false, templateVersion: 1, async resolve() {
  return { data: { caseId: 'CASE', values: { code: '001' }, source: { sheet: 'data', row: 2, file: 'local.xlsx' } } };
} };
const pass = { status: 'PASS' as const, summary: { passed: 1 } };

test('A15 跨日复用原始解析依据，另一进程、改身份、改上限、换模板和换批次不能接手', async ({}, info) => {
  const directory = info.outputPath('checkpoints');
  const schema = { moduleId: 'example', version: 1, fields: { code: 'text', date: 'date' } } as const;
  const file = await initTemplate(info.outputPath('sample.xlsx'), schema, {
    rows: [{ case_id: 'CASE', code: 'key-{{run.id}}', date: '{{today}}' }],
  });
  const options = { ...original, directory, async resolve(fixed: SeedBasis) {
    return { data: (await loadWorkbook(file, schema, { ...fixed, now: new Date(fixed.now) }))[0]! };
  } };
  const first = await openCheckpoint(options);
  expect(first.data.values).toEqual({ code: 'key-first-run', date: '2026-12-12' });
  await expect(openCheckpoint(options)).rejects.toThrow('占用');
  const script = `
    import { openCheckpoint } from './src/core/index.ts';
    const settings = JSON.parse(process.argv[1]);
    try { await openCheckpoint({...settings, resolve: async () => { throw Error('不应获取'); }}); }
    catch (error) { console.log(error.message); }
  `;
  const child = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(options)]);
  expect(child.stdout).toContain('占用');
  await first.dispose();
  const resumed = await openCheckpoint({ ...options, basis: { ...basis, runId: 'later', now: '2026-12-12T16:01:00Z' } });
  expect(resumed.basis).toEqual(basis);
  expect(resumed.data).toEqual(first.data);
  expect(resumed.reference).toBe(first.reference);
  await resumed.dispose();
  const [name] = await readdir(directory);
  expect(name).toMatch(/^[a-f0-9]{64}$/);
  const dir = join(directory, name!);
  for (const folder of [directory, dir]) expect((await stat(folder)).mode & 0o777).toBe(0o700);
  expect((await stat(join(dir, 'input'))).mode & 0o777).toBe(0o600);
  expect(await readFile(join(dir, 'input'), 'utf8')).not.toMatch(/private-stable-target|local-role|key-first-run/);
  for (const change of [{ identity: 'other' }, { environment: 'other' }, { businessId: 'other' }, { limit: 3 },
    { actions: ['save', 'upload'] }]) {
    await expect(openCheckpoint({ ...options, target: { ...target, ...change } })).rejects.toThrow('不一致');
  }
  await expect(openCheckpoint({ ...options, basis: { ...basis, timeZone: 'UTC' } })).rejects.toThrow('时区');
  await expect(openCheckpoint({ ...options, templateVersion: 2 })).rejects.toThrow('已变化');
  await expect(openCheckpoint({ ...options, resolve: original.resolve })).rejects.toThrow('已变化');
  await writeFile(join(dir, 'input'), '{"version":0}');
  await expect(openCheckpoint(options)).rejects.toThrow('损坏或版本不兼容');
});

test('A13/A15 意图原子发布先于发送，竞争者、错误动作和落盘冲突零转发', async ({}, info) => {
  const directory = info.outputPath('actions');
  const options = { ...original, directory };
  let sent = 0;
  const forward = async () => { sent++; };
  const dry = await openCheckpoint({ ...options, dryRun: true });
  await expect(dry.send('upload', {}, {}, forward)).rejects.toThrow('占用');
  await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
  const journal = await openCheckpoint(options);
  await expect(journal.send('save', {}, {}, forward)).rejects.toThrow('前序');
  await expect(journal.send('upload', { row: 1 }, { row: 2 }, forward)).rejects.toThrow('授权');
  expect(sent).toBe(0);
  const dir = join(directory, (await readdir(directory)).find(name => !name.startsWith('.'))!);
  const send = () => journal.send('upload', { a: false, b: 0 }, { b: 0, a: false }, async () => {
    expect((await stat(join(dir, '0-intent'))).mode & 0o777).toBe(0o600);
    await forward();
  });
  const both = await Promise.allSettled([send(), send()]);
  expect(both.map(item => item.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(sent).toBe(1);
  await journal.receipt('upload', 'saved-id');
  await expect(journal.confirm('upload', 'other', pass)).rejects.toThrow('禁止交接');
  await expect(journal.confirm('upload', 'saved-id', { ...pass, status: 'INCOMPLETE' })).rejects.toThrow('禁止交接');
  await journal.confirm('upload', 'saved-id', pass);
  await writeFile(join(dir, '1-intent'), 'collision', { flag: 'wx', mode: 0o600 });
  await expect(journal.send('save', {}, {}, forward)).rejects.toThrow('原子发布');
  expect(await readFile(join(dir, '1-intent'), 'utf8')).toBe('collision');
  expect(sent).toBe(1);
  await journal.dispose();
  await expect(openCheckpoint(options)).rejects.toThrow('损坏');
  await chmod(directory, 0o755);
  await expect(openCheckpoint(options)).rejects.toThrow('权限');
});

test('A15 附件同名异内容、替换和错行拒绝，上传后保存中断仅查询原绑定', async ({ page }, info) => {
  const root = info.outputPath('attachments');
  const other = info.outputPath('other');
  await mkdir(root);
  await mkdir(other);
  const path = join(root, 'fixture.txt');
  await writeFile(path, 'first');
  await writeFile(join(other, 'fixture.txt'), 'other');
  await symlink(join(other, 'fixture.txt'), join(root, 'escape'));
  await expect(readMaterial(root, 'escape')).rejects.toThrow('来源');
  const { proof } = await readMaterial(root, path);
  const replacement = await readMaterial(other, 'fixture.txt');
  expect(proof.size).toBe(replacement.proof.size);
  expect(proof.sha256).not.toBe(replacement.proof.sha256);
  const options = { ...original, directory: info.outputPath('state'), async resolve() {
    return { ...await original.resolve(), materials: [(await readMaterial(root, path)).proof] };
  } };
  const expected = { ...proof, target: 'record', sheet: 'lines', lineNo: 2 };
  const counts = actionCounts();
  const journal = await openCheckpoint(options);
  await page.setContent('<input type="file">');
  await writeFile(path, 'other');
  await expect(readMaterial(root, path, proof)).rejects.toThrow('内容');
  expect(counts.upload).toBe(0);
  await writeFile(path, 'first');
  const material = await readMaterial(root, path, proof);
  await page.locator('input').setInputFiles({ name: 'fixture.txt', mimeType: 'text/plain', buffer: material.buffer });
  const selected = await page.locator('input').evaluate(async (element: HTMLInputElement) =>
    Array.from(new Uint8Array(await element.files![0]!.arrayBuffer())));
  const selectedProof = { size: selected.length, sha256: createHash('sha256').update(Buffer.from(selected)).digest('hex') };
  expect(selectedProof).toEqual(proof);
  const received = new Map<string, MaterialBinding>();
  await journal.send('upload', expected, { ...expected, ...selectedProof }, async () => {
    counts.upload++;
    received.set('file-1', { ...expected, ...selectedProof, id: 'file-1', readable: true });
  });
  const binding = received.get('file-1')!;
  const receipt = { ...expected, id: binding.id };
  expect(checkBinding(receipt, [{ ...binding, lineNo: 1 }])).toBe('FAIL');
  expect(checkBinding(receipt, [{ ...binding, ...replacement.proof }])).toBe('FAIL');
  expect(checkBinding(receipt, [{ ...binding, readable: false }])).toBe('INCOMPLETE');
  expect(checkBinding(receipt, [{ ...binding, id: 'expired' }])).toBe('INCOMPLETE');
  expect(checkBinding(receipt, [binding, binding])).toBe('PASS');
  await journal.dispose(); // process stopped before recording the upload receipt
  await writeFile(path, 'other');
  await expect(openCheckpoint(options)).rejects.toThrow('附件内容已变化');
  await writeFile(path, 'first');
  const resume = await openCheckpoint(options);
  await expect(resume.send('upload', expected, expected, async () => counts.upload++)).rejects.toThrow('只允许查询');
  counts.query++;
  await resume.confirm('upload', 'record', { status: checkBinding(receipt, [...received.values()]), summary: { matches: 1 } });
  await expect(resume.send('save', receipt, receipt, async () => {
    counts.save++; throw new Error('interrupted');
  })).rejects.toThrow('interrupted');
  await resume.dispose();
  const final = await openCheckpoint(options);
  await expect(final.send('save', receipt, receipt, async () => counts.save++)).rejects.toThrow('前序');
  counts.query++;
  await final.confirm('upload', 'record', { status: checkBinding(receipt, [...received.values()]), summary: { matches: 1 } });
  await expect(final.send('save', receipt, receipt, async () => counts.save++)).rejects.toThrow('只允许查询');
  expect(final.stage).toMatchObject({ action: 'save', state: 'intent' });
  expect(counts).toEqual({ ...actionCounts(), query: 2, upload: 1, save: 1 });
  await info.attach('binding', { contentType: 'application/json', body: JSON.stringify({ counts, pending: final.stage?.state }) });
  await final.dispose();
});

test('A15 空回执、缺失内容证明和非布尔可读标记不能确认附件归属', () => {
  const expected = { target: 'record', sheet: 'lines', lineNo: 2, size: 5, sha256: 'f'.repeat(64) };
  const actual = { ...expected, id: 'file', readable: true };
  expect(checkBinding(expected, [actual])).toBe('PASS');
  expect(checkBinding({ ...expected, id: '' }, [actual])).toBe('INCOMPLETE');
  expect(checkBinding(expected, [{ ...actual, id: ' ' }])).toBe('INCOMPLETE');
  expect(checkBinding(expected, [{ ...actual, readable: 'false' as unknown as boolean }])).toBe('INCOMPLETE');
  expect(checkBinding({ ...expected, sha256: '' }, [{ ...actual, sha256: '' }])).toBe('INCOMPLETE');
  expect(checkBinding(expected, [{ ...actual, sha256: '' }])).toBe('INCOMPLETE');
});
