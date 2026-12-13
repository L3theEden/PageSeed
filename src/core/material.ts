import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export interface MaterialProof {
  size: number;
  sha256: string;
}

export interface MaterialBinding extends MaterialProof {
  id: string;
  target: string;
  sheet: string;
  lineNo: number;
  readable: boolean;
}

/** Return the very bytes checked for upload. Neither the path nor this private proof belongs in a report. */
export async function readMaterial(root: string, path: string, expected?: MaterialProof) {
  try {
    const allowed = await realpath(root);
    const source = await realpath(resolve(root, path));
    const local = relative(allowed, source);
    if (!local || isAbsolute(local) || local === '..' || local.startsWith('..' + sep)) throw new Error();
    const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await handle.stat()).isFile()) throw new Error();
      const buffer = await handle.readFile();
      const proof = { size: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') };
      if (expected && (proof.size !== expected.size || proof.sha256 !== expected.sha256)) throw new Error();
      return { proof, buffer };
    } finally {
      await handle.close();
    }
  } catch {
    throw new Error('附件来源、内容或可读性不符合要求，停止上传');
  }
}

type ExpectedBinding = Omit<MaterialBinding, 'id' | 'readable'> & { id?: string };

function hasBindingEvidence(binding: ExpectedBinding) {
  return typeof binding?.target === 'string' && binding.target.trim() !== '' &&
    typeof binding.sheet === 'string' && binding.sheet.trim() !== '' &&
    Number.isSafeInteger(binding.lineNo) && binding.lineNo > 0 &&
    Number.isSafeInteger(binding.size) && binding.size >= 0 &&
    typeof binding.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(binding.sha256);
}

export function checkBinding(expected: ExpectedBinding, observations: readonly MaterialBinding[]) {
  if (!hasBindingEvidence(expected) || expected.id !== undefined &&
      (typeof expected.id !== 'string' || !expected.id.trim())) return 'INCOMPLETE';
  const unique = new Map<string, MaterialBinding>();
  for (const item of observations) {
    if (typeof item?.id !== 'string' || !item.id.trim()) return 'INCOMPLETE';
    const previous = unique.get(item.id);
    if (previous && (previous.sha256 !== item.sha256 || previous.size !== item.size || previous.target !== item.target ||
        previous.sheet !== item.sheet || previous.lineNo !== item.lineNo || previous.readable !== item.readable)) return 'FAIL';
    unique.set(item.id, item);
  }
  const matches = [...unique.values()].filter(item => expected.id ? item.id === expected.id :
    item.target === expected.target && item.sheet === expected.sheet && item.lineNo === expected.lineNo);
  const [item] = matches;
  if (!item || !hasBindingEvidence(item)) return 'INCOMPLETE';
  if (matches.length !== 1 || item.target !== expected.target || item.sheet !== expected.sheet ||
      item.lineNo !== expected.lineNo || item.size !== expected.size || item.sha256 !== expected.sha256) return 'FAIL';
  return item.readable === true ? 'PASS' : 'INCOMPLETE';
}
