import { launchAttachBrowser } from '../../core/attach.ts';
import { show } from '../args.ts';
import type { Command } from '../args.ts';

export const browser: Command = async ({ arg, values, usageFor }) => {
  usageFor(2, ['channel', 'port', 'incognito', 'url']);
  if (arg !== 'open') throw new Error('用法为 browser open，见 --help');
  if (values.channel !== undefined && values.channel !== 'chrome' && values.channel !== 'msedge') {
    throw new Error('--channel 仅接受 chrome 或 msedge');
  }
  show(await launchAttachBrowser({
    channel: values.channel,
    port: values.port !== undefined ? Number(values.port) : undefined,
    url: values.url,
    incognito: values.incognito,
  }));
  if (!values.incognito) console.log('可在该浏览器中打开普通标签页，也可用 ⌘⇧N 新开无痕窗口。');
  return 0;
};
