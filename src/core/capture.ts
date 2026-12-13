import type { Frame } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { connectAttachedPage } from './attach.ts';
import type { AttachOptions } from './attach.ts';
import { assertAuthenticated } from './environment.ts';
import { pageDetailRows } from './module.ts';
import type { Environment, PageModule, PageValues } from './module.ts';
import { createRedactor, portableText } from './redact.ts';
import { assertAllowedOrigin, assertPageRoute } from './route.ts';
import { checkTemplate, initTemplate } from './template.ts';
import type { TemplateRow } from './template.ts';
import { detailSchemas, loadWorkbook, readWorkbookFile } from './workbook.ts';
import type { WorkbookSchema } from './workbook.ts';
import { fieldSpec, isBlank, parseField, resolveOptions } from './workbook-fields.ts';
import { appendWorkbookRows } from './xlsx-append.ts';

export interface CaptureOptions {
  module: PageModule;
  environment: Environment;
  attach: AttachOptions;
  caseId: string;
  caseName?: string;
  out?: string;
  append?: string;
}

const nonText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00a0\u200b\u200c\u200d\ufeff\ufffe\uffff]/u;

function pathFor(options: CaptureOptions) {
  if (options.out !== undefined && options.append !== undefined) throw new Error('--out 与 --append 只能选一个。');
  const file = resolve(options.append ?? options.out ?? join('output', 'captures', `${options.module.schema.moduleId}-${randomUUID()}.xlsx`));
  if (extname(file).toLowerCase() !== '.xlsx') throw new Error('采值输出路径应使用 .xlsx 扩展名。');
  if (!options.caseId || options.caseId.trim() !== options.caseId || /[,\r\n\t]/.test(options.caseId) || options.caseId === '__CLEAR__' ||
      nonText.test(options.caseId) || options.caseId.length > 32_767) throw new Error('case_id 应为非空的单行文本，且不含逗号、首尾空格、控制字符或不可见空白。');
  if (options.caseName && (nonText.test(options.caseName) || options.caseName.length > 32_767)) {
    throw new Error('case_name 文本过长或含不可见空白、控制字符。');
  }
  return file;
}

function captureRows(pageValues: PageValues, options: CaptureOptions, file: string) {
  const { module: { schema }, caseId, caseName, environment } = options;
  const parsing = resolveOptions({ timeZone: environment.timeZone });
  const omittedFields: string[] = [];

  function fields(values: Record<string, unknown>, definitions: WorkbookSchema['fields'], at: string) {
    const captured: [string, NonNullable<TemplateRow[string]>][] = [];
    for (const [field, definition] of Object.entries(definitions)) {
      const value = Object.hasOwn(values, field) ? values[field] : undefined;
      if (isBlank(value) || (Array.isArray(value) && value.length === 0)) continue;
      const spec = fieldSpec(definition);
      if (spec.sensitive) {
        omittedFields.push(`${at}.${field}`);
        continue;
      }
      let original = value;
      if (spec.kind === 'multi' && Array.isArray(value) && value.every(entry => typeof entry === 'string' && !/[;；]/.test(entry))) {
        original = value.join(';');
      }
      if (typeof original !== 'string' && typeof original !== 'number' && typeof original !== 'boolean' && !(original instanceof Date)) {
        throw new Error(`${at}.${field} 的页面值无法表示为模板支持的类型。`);
      }
      if (typeof original === 'string' && (/{{[^{}]+}}/.test(original) || original.length > 32_767 || nonText.test(original))) {
        throw new Error(`${at}.${field} 含动态占位符、不可见空白或过长文本，无法原样采集。`);
      }
      const literal = typeof original === 'string' && spec.kind === 'text' && /^\\*__CLEAR__$/.test(original)
        ? `\\${original}` : original;
      try {
        const parsed = parseField(literal, definition, file, parsing, true);
        if (parsed === undefined) continue;
        if (parsed === null) throw new Error('页面实值会被解释为清空指令。');
        if (typeof parsed === 'string') {
          if (spec.kind === 'date' && parsed >= '1900-03-01') {
            captured.push([field, new Date(`${parsed}T00:00:00.000Z`)]);
          } else captured.push([field, spec.kind === 'text' ? literal as string : parsed]);
        } else {
          captured.push([field, typeof parsed === 'object' ? parsed.join(';') : parsed]);
        }
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : '页面值与模板类型不兼容。';
        throw new Error(`${at}.${field}：${reason}`, { cause });
      }
    }
    return Object.fromEntries(captured);
  }

  const data = { case_id: caseId, ...(caseName?.trim() ? { case_name: caseName } : {}), ...fields(pageValues, schema.fields, 'data') };
  const detailEntries = detailSchemas(schema).map(detail => {
    const lineNumbers = new Set<number>();
    const rows: TemplateRow[] = [];
    for (const item of pageDetailRows(pageValues, detail) ?? []) {
      const { line_no: lineNo } = item;
      if (!Number.isSafeInteger(lineNo) || lineNo <= 0 || lineNumbers.has(lineNo)) {
        throw new Error(`${detail.sheet} 页面明细行缺少唯一的正整数 line_no。请核对模块采值配置。`);
      }
      lineNumbers.add(lineNo);
      const values = fields(item, detail.fields, `${detail.sheet}[${lineNo}]`);
      if (Object.keys(values).length > 0) rows.push({ case_id: caseId, line_no: lineNo, ...values });
    }
    return [detail.sheet, rows] as const;
  });
  const { items = [], ...details } = Object.fromEntries(detailEntries);
  return { data, items, details, omittedFields };
}

async function validateCaptured(file: string, options: CaptureOptions) {
  const rows = await loadWorkbook(file, options.module.schema, { timeZone: options.environment.timeZone });
  if (!rows.some(row => row.caseId === options.caseId)) throw new Error('采值工作簿未能通过用例回读，原工作簿保持不变。');
}

async function create(file: string, options: CaptureOptions, { data, items, details }: ReturnType<typeof captureRows>,
  beforePublish: () => Promise<void>) {
  await mkdir(dirname(file), { recursive: true });
  const staging = await mkdtemp(join(dirname(file), '.pageseed-capture-'));
  try {
    const candidate = join(staging, basename(file));
    await initTemplate(candidate, options.module.schema, { rows: [data], items, details });
    await validateCaptured(candidate, options);
    await chmod(candidate, 0o600);
    // Publish after validation without replacing a file created by another process.
    await beforePublish();
    await link(candidate, file).catch(cause => {
      if ((cause as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('目标文件已存在。请改用新路径或明确指定 --append。');
      throw cause;
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function append(file: string, options: CaptureOptions, { data, items, details }: ReturnType<typeof captureRows>,
  beforePublish: () => Promise<void>) {
  const lock = `${file}.pageseed-capture.lock`;
  const locking = await open(lock, 'wx', 0o600).catch(cause => {
    if ((cause as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('工作簿已有追加锁，请等当前操作结束。');
    throw cause;
  });
  const temporary = join(dirname(file), `.pageseed-capture-${randomUUID()}.xlsx`);
  try {
    const info = await lstat(file);
    if (!info.isFile()) throw new Error('--append 仅支持已有普通工作簿文件，不支持符号链接。');
    const original = await readFile(file);
    const schema = options.module.schema;
    const check = await checkTemplate(file, schema);
    if (!check.compatible) throw new Error(`无法追加到不兼容工作簿。${check.differences.join(' ')}`);
    const { workbook } = await readWorkbookFile(file);
    const main = workbook.getWorksheet('data')!;
    let idColumn = 0;
    main.getRow(1).eachCell((cell, number) => { if (cell.value === 'case_id') idColumn = number; });
    main.eachRow((row, number) => {
      if (number > 1 && row.getCell(idColumn).value === options.caseId) throw new Error('case_id 已存在。请为新用例使用其他标识。');
    });
    const additions = new Map<string, readonly TemplateRow[]>([['data', [data]], ['items', items], ...Object.entries(details)]);
    const output = await appendWorkbookRows(original, workbook, additions);
    await writeFile(temporary, output, { flag: 'wx', mode: 0o600 });
    await validateCaptured(temporary, options);
    await chmod(temporary, info.mode & 0o777);
    await beforePublish();
    const current = await lstat(file);
    if (!current.isFile() || current.ino !== info.ino || current.dev !== info.dev || !original.equals(await readFile(file))) {
      throw new Error('工作簿在采集中已变化，请重新核对后再追加。');
    }
    await rename(temporary, file);
  } finally {
    await locking.close();
    await rm(lock, { force: true });
    await rm(temporary, { force: true });
  }
}

export async function capture(options: CaptureOptions) {
  const file = pathFor(options);
  const { module, environment, attach } = options;
  const readValues = module.readValues;
  if (!readValues) throw new Error('该模块没有实现 readValues，无法采集当前页面。');
  const redactor = createRedactor(module.schema, undefined, module);
  assertAllowedOrigin(attach.url, environment);
  assertPageRoute(attach.url, module);
  const attached = await connectAttachedPage({ ...attach, environment, openIfMissing: false, readOnly: true, exactUrlOnly: true });
  const target = attached.page.url();
  redactor.rememberUrl(new URL(attach.url));
  redactor.rememberUrl(new URL(target), module.urlPatterns);
  let navigated = false;
  const onNavigation = (frame: Frame) => { if (frame === attached.page.mainFrame()) navigated = true; };
  attached.page.on('framenavigated', onNavigation);
  function assertTarget() {
    const current = attached.page.url();
    assertAllowedOrigin(current, environment);
    if (navigated || attached.page.isClosed() || current !== target) {
      throw new Error('目标标签页在采集中已切换，未写入工作簿。');
    }
    assertPageRoute(current, module);
  }
  async function readPage<T>(action: () => Promise<T>, error: string) {
    assertTarget();
    let result: T;
    try {
      result = await action();
    } catch (cause) {
      assertTarget();
      if (redactor.sensitive) throw new Error(error);
      const message = cause instanceof Error ? cause.message : String(cause);
      const safe = portableText(redactor.redact(message));
      if (safe === message) throw cause;
      throw new Error(safe, { cause });
    }
    assertTarget();
    return result;
  }
  let identity: string | undefined;
  async function assertIdentity() {
    if (module.readIdentity) {
      const current = await readPage(() => module.readIdentity!(attached.page).catch(() => ''), '无法核对当前对象。');
      if (!current?.trim() || identity !== undefined && identity !== current) throw new Error('无法确认同一记录和会话，停止采值。');
      identity = current;
    }
  }
  async function confirmReadOnly() {
    await readPage(() => assertAuthenticated(attached.page, environment), '无法确认页面的登录状态。');
    await assertIdentity();
    await readPage(() => module.assertReady(attached.page, 'capture'),
      '无法确认只读状态。请核对当前身份和表单，需编辑或取锁时停止采值。');
    await assertIdentity();
  }
  let rows: ReturnType<typeof captureRows>;
  try {
    await confirmReadOnly();
    const pageValues = await readPage(() => readValues.call(module, attached.page), '无法读取当前页面字段。请确认表单可见且控件未变化。');
    rows = captureRows(pageValues, options, file);
    if (options.append !== undefined) await append(file, options, rows, confirmReadOnly);
    else await create(file, options, rows, confirmReadOnly);
  } finally {
    attached.page.off('framenavigated', onNavigation);
    await attached.disconnect();
  }
  const details = Object.entries(rows.details);
  return {
    path: file, caseId: options.caseId, items: rows.items.length, omittedSensitive: rows.omittedFields.length,
    ...(rows.omittedFields.length && { omittedFields: rows.omittedFields }),
    ...(details.length ? { details: Object.fromEntries(details.map(([name, entries]) => [name, entries.length])) } : {}),
  };
}
