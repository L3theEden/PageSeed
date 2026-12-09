import { execFileSync } from 'node:child_process';

export function clipboardUrl() {
  if (process.platform !== 'darwin') throw new Error('--url-clip 需要 macOS 剪贴板');
  const text = execFileSync('/usr/bin/pbpaste', { encoding: 'utf8', timeout: 5000, maxBuffer: 65536 }).trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('剪贴板中没有有效的 HTTP(S) 表单网址');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[\r\n\t]/.test(text)) {
    throw new Error('剪贴板中没有有效的 HTTP(S) 表单网址');
  }
  return url.href;
}

export function copyBusinessId(value: string) {
  if (process.platform !== 'darwin') throw new Error('--copy-id 需要 macOS 剪贴板');
  execFileSync('/usr/bin/pbcopy', { input: value, timeout: 5000, stdio: ['pipe', 'ignore', 'ignore'] });
}
