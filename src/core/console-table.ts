function width(text: string) {
  return [...text].reduce((length, character) => length + (/\p{Mark}/u.test(character) ? 0 :
    /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60\p{Extended_Pictographic}]/u.test(character) ? 2 : 1), 0);
}

function cell(value: unknown, max: number): string {
  const clean = (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value) ?? '')
    .replace(/[\p{C}]/gu, ' ');
  if (width(clean) <= max) return clean;
  let result = '';
  let length = 0;
  for (const character of clean) {
    length += width(character);
    if (length >= max) break;
    result += character;
  }
  return result + '…';
}

export function formatTable(headers: readonly string[], rows: readonly (readonly unknown[])[], max?: readonly number[]) {
  if (!rows.length) return '没有记录。';
  const formatted = [headers, ...rows.map(row => headers.map((_, index) => cell(row[index], max?.[index] ?? 44)))];
  const sizes = headers.map((_, index) => formatted.reduce((maximum, row) => Math.max(maximum, width(row[index] ?? '')), 0));
  return formatted.map(row => row.map((value, index) => value + ' '.repeat(sizes[index]! - width(value)))
    .join('  ').trimEnd()).join('\n');
}
