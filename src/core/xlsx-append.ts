import { posix } from 'node:path';
import JSZip from 'jszip';
import type { Workbook, Worksheet } from 'exceljs';
import type { TemplateRow } from './template.ts';

const rowLimit = 1_048_576;
const columnLimit = 16_384;

function attributes(tag: string) {
  return Object.fromEntries([...tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    .map(match => [match[1]!, match[2] ?? match[3]!]));
}

function xmlEntries(xml: string, name: 'sheet' | 'Relationship' | 'col' | 'c') {
  return [...xml.matchAll(new RegExp(`<${name}(?=\\s|/|>)([^>]*?)>`, 'g'))];
}

function letter(column: number) {
  let result = '';
  for (let index = column; index > 0; index = Math.floor((index - 1) / 26)) {
    result = String.fromCharCode(65 + (index - 1) % 26) + result;
  }
  return result;
}

function columnIndex(label: string) {
  return [...label].reduce((index, character) => index * 26 + character.charCodeAt(0) - 64, 0);
}

function escapeXml(value: string) {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(value)) throw new Error('字段含 XLSX 不支持的控制字符。');
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;');
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as const;

function sheetName(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (_match, entity: string) => {
    if (entity.startsWith('#x')) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return entities[entity as keyof typeof entities];
  });
}

async function sheetPart(zip: JSZip, sheet: string) {
  const workbook = await zip.file('xl/workbook.xml')?.async('string');
  const relationships = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
  if (!workbook || !relationships) throw new Error('无法定位工作簿数据区，请先另存为标准 XLSX。');
  const entries = xmlEntries(workbook, 'sheet').map(tag => attributes(tag[1]!))
    .filter(entry => entry.name !== undefined && sheetName(entry.name) === sheet);
  const relationId = entries.length === 1 ? entries[0]?.['r:id'] : undefined;
  const related = xmlEntries(relationships, 'Relationship').map(tag => attributes(tag[1]!))
    .filter(entry => entry.Id === relationId && entry.Type?.endsWith('/worksheet') && !entry.TargetMode);
  const target = related.length === 1 && related[0]?.Target;
  const part = target && (target.startsWith('/') ? target.slice(1) : posix.join('xl', target));
  if (!part || !/^xl\/worksheets\/[\w.-]+\.xml$/.test(part) || !zip.file(part)) {
    throw new Error(`无法定位 ${sheet} 工作表的数据区，请先另存为标准 XLSX。`);
  }
  return part;
}

function styleOptions(zipStyles: string | undefined) {
  const cellFormats = zipStyles?.match(/<cellXfs(?:\s[^>]*?)?>([\s\S]*?)<\/cellXfs>/)?.[1];
  const ids = cellFormats ? [...cellFormats.matchAll(/<xf(?=\s|\/|>)([^>]*?)>/g)]
    .map(entry => attributes(entry[1]!).numFmtId) : [];
  const text = ids.indexOf('49');
  const date = ids.findIndex(id => ['14', '15', '16', '17', '22'].includes(id ?? ''));
  return { text: text === -1 ? undefined : String(text), date: date === -1 ? undefined : String(date) };
}

function stylesForColumns(xml: string, sheet: Worksheet, fallback: ReturnType<typeof styleOptions>) {
  const styles = xmlEntries(xml, 'col').map(tag => attributes(tag[1]!));
  const cells = xmlEntries(xml, 'c').flatMap(tag => {
    const { r, s } = attributes(tag[1]!);
    const position = r && /^([A-Z]+)(\d+)$/.exec(r);
    return position && Number(position[2]) > 1 && s && /^\d+$/.test(s) ? [{ r, s, column: columnIndex(position[1]!) }] : [];
  });
  const dateFormat = (format: string | undefined) => format !== undefined && /y/i.test(format) && /d/i.test(format);
  return (column: number, value: NonNullable<TemplateRow[string]>) => {
    const preferred = styles.find(({ min, max, style }) => style && /^\d+$/.test(style) && Number(min) <= column && column <= Number(max))?.style;
    if (value instanceof Date) {
      if (preferred !== undefined && dateFormat(sheet.getColumn(column).numFmt)) return preferred;
      const found = cells.find(cell => cell.column === column && dateFormat(sheet.getCell(cell.r!).numFmt));
      if (found) return found.s;
      const donor = cells.find(cell => dateFormat(sheet.getCell(cell.r!).numFmt));
      return donor?.s ?? fallback.date;
    }
    if (typeof value === 'string') {
      if (preferred !== undefined && sheet.getColumn(column).numFmt === '@') return preferred;
      return cells.find(cell => cell.column === column && sheet.getCell(cell.r!).numFmt === '@')?.s ?? fallback.text ?? preferred;
    }
    return preferred;
  };
}

function cellXml(address: string, value: NonNullable<TemplateRow[string]>, style: string | undefined, date1904: boolean) {
  const opening = `<c r="${address}"${style ? ` s="${style}"` : ''}`;
  if (value instanceof Date) {
    if (!style) throw new Error(`单元格 ${address} 没有可用的日期格式。请在原表将该列设为日期格式或另存模板。`);
    const serial = value.getTime() / 86_400_000 + 25_569 - (date1904 ? 1462 : 0);
    return `${opening}><v>${serial}</v></c>`;
  }
  if (typeof value === 'number') return `${opening}><v>${value}</v></c>`;
  if (typeof value === 'boolean') return `${opening} t="b"><v>${Number(value)}</v></c>`;
  return `${opening} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

type Additions = Map<number, Map<number, NonNullable<TemplateRow[string]>>>;

function appendXml(xml: string, sheet: Worksheet, rows: readonly TemplateRow[], date1904: boolean,
  fallback: ReturnType<typeof styleOptions>): string {
  const body = [...xml.matchAll(/<sheetData(?:\s[^>]*)?>([\s\S]*?)<\/sheetData>/g)];
  if (body.length !== 1 || /<tableParts(?=\s|>)/.test(xml)) {
    throw new Error(`${sheet.name} 使用未支持的工作表结构。请复制数据到标准模板后追加。`);
  }
  const section = body[0]!;
  const rawRows = [...section[1]!.matchAll(/<row(?=\s|\/|>)([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)];
  const headers = new Map<string, number>();
  const additions: Additions = new Map();
  let lastColumn = sheet.columnCount;
  let lastRow = 1;
  sheet.getRow(1).eachCell((cell, column) => {
    if (typeof cell.value === 'string') headers.set(cell.value, column);
  });
  sheet.eachRow(row => { if (row.hasValues) lastRow = row.number; });
  const needed = new Set(rows.flatMap(row => Object.keys(row)));
  for (const field of needed) {
    if (headers.has(field)) continue;
    headers.set(field, ++lastColumn);
    if (!additions.has(1)) additions.set(1, new Map());
    additions.get(1)!.set(lastColumn, field);
  }
  for (const row of rows) {
    const cells = new Map<number, NonNullable<TemplateRow[string]>>();
    for (const [key, value] of Object.entries(row)) {
      if (value !== null && value !== undefined) cells.set(headers.get(key)!, value);
    }
    additions.set(++lastRow, cells);
  }
  if (lastRow > rowLimit || lastColumn > columnLimit) throw new Error(`${sheet.name} 已达到 XLSX 行列容量限制。`);
  const printStyle = stylesForColumns(xml, sheet, fallback);
  const headerStyle = rawRows[0]?.[2] && xmlEntries(rawRows[0][2], 'c')[0];
  const headingStyle = headerStyle ? attributes(headerStyle[1]!).s : undefined;
  function renderCells(rowNumber: number, raw = '') {
    const added = additions.get(rowNumber)!;
    const original = [...raw.matchAll(/<c(?=\s|\/|>)([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)];
    if (raw.replace(/<c(?=\s|\/|>)[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, '').trim()) {
      throw new Error(`${sheet.name} 第 ${rowNumber} 行含特殊单元格结构，无法安全追加。`);
    }
    const columns = new Map<number, string>();
    const ghostStyles = new Map<number, string>();
    for (const cell of original) {
      const { r, s } = attributes(cell[1]!);
      const coordinates = r && /^([A-Z]+)(\d+)$/.exec(r);
      if (!coordinates || Number(coordinates[2]) !== rowNumber) throw new Error(`${sheet.name} 单元格坐标不符合标准 XLSX。`);
      const index = columnIndex(coordinates[1]!);
      if (added.has(index)) {
        if (cell[2]?.trim()) throw new Error(`${sheet.name}!${r} 已有数据，未追加。`);
        if (s && /^\d+$/.test(s)) ghostStyles.set(index, s);
      } else columns.set(index, cell[0]);
    }
    for (const [index, value] of added) {
      const style = rowNumber === 1 ? headingStyle : value instanceof Date ? printStyle(index, value) :
        ghostStyles.get(index) ?? printStyle(index, value);
      columns.set(index, cellXml(`${letter(index)}${rowNumber}`, value, style, date1904));
    }
    additions.delete(rowNumber);
    return [...columns].sort(([left], [right]) => left - right).map(([, cell]) => cell).join('');
  }
  const inserted: string[] = [];
  let cursor = 0;
  function writeMissing(before: number) {
    for (const row of [...additions.keys()].filter(row => row < before).sort((a, b) => a - b)) {
      inserted.push(`<row r="${row}">${renderCells(row)}</row>`);
    }
  }
  for (const raw of rawRows) {
    inserted.push(section[1]!.slice(cursor, raw.index));
    cursor = raw.index + raw[0].length;
    const rowNumber = Number(attributes(raw[1]!).r);
    if (!Number.isSafeInteger(rowNumber) || rowNumber < 1) throw new Error(`${sheet.name} 行号不符合标准 XLSX。`);
    writeMissing(rowNumber);
    if (!additions.has(rowNumber)) inserted.push(raw[0]);
    else inserted.push(`<row${raw[1]!.replace(/\s+spans=(?:"[^"]*"|'[^']*')/, '')}>${renderCells(rowNumber, raw[2])}</row>`);
  }
  writeMissing(rowLimit + 1);
  inserted.push(section[1]!.slice(cursor));
  const sheetData = section[0].replace(/^(<sheetData[^>]*>)[\s\S]*(<\/sheetData>)$/, (_, start, end) => `${start}${inserted.join('')}${end}`);
  return (xml.slice(0, section.index) + sheetData + xml.slice(section.index + section[0].length))
    .replace(/(<dimension\s+ref=")([A-Z]+\d+)(?::([A-Z]+)(\d+))?("\s*\/>)/, (_, start, first, column, row, end) => {
      const finalColumn = Math.max(lastColumn, column ? columnIndex(column) : 0);
      return `${start}${first}:${letter(finalColumn)}${Math.max(lastRow, Number(row ?? 0))}${end}`;
    });
}

export async function appendWorkbookRows(original: Buffer, workbook: Workbook, additions: ReadonlyMap<string, readonly TemplateRow[]>) {
  const zip = await JSZip.loadAsync(original, { checkCRC32: true });
  if (Object.keys(zip.files).some(path => /(^|\/)_(?:xmlsignatures)(\/|$)/i.test(path))) {
    throw new Error('已签名的工作簿无法原地追加，请先复制为未签名模板。');
  }
  const fallback = styleOptions(await zip.file('xl/styles.xml')?.async('string'));
  for (const [name, rows] of additions) {
    if (!rows.length) continue;
    const sheet = workbook.getWorksheet(name);
    if (!sheet) throw new Error(`工作簿缺少 ${name} 工作表，无法追加采值。`);
    const part = await sheetPart(zip, name);
    const xml = await zip.file(part)!.async('string');
    zip.file(part, appendXml(xml, sheet, rows, Boolean(workbook.properties.date1904), fallback));
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
