import { show } from '../args.ts';
import type { Command } from '../args.ts';

export const scaffold: Command = async ({ arg, target, moduleName, usageFor }) => {
  usageFor(arg === 'module' ? 4 : 3, []);
  if (!target || (arg !== 'system' && arg !== 'module')) throw new Error('见 scaffold system|module 的用法');
  const { scaffold: generate } = await import('../../core/scaffold.ts');
  show(await generate(arg, target, moduleName));
  return 0;
};
