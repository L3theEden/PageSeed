import { scenarios } from '../../systems/registry.ts';
import { show } from '../args.ts';
import type { Command } from '../args.ts';

export const scaffold: Command = async ({ arg, target, moduleName, usageFor }) => {
  if (arg !== 'system' && arg !== 'module' && arg !== 'scenario') throw new Error('见 scaffold system|module|scenario 的用法');
  usageFor(arg === 'system' ? 3 : 4, []);
  if (!target) throw new Error('请提供系统名称。');
  if (arg === 'scenario' && moduleName && scenarios.get(target)?.has(moduleName)) {
    throw new Error(`场景 ${target}/${moduleName} 已存在。脚手架不会覆盖现有内容。`);
  }
  const { scaffold: generate } = await import('../../core/scaffold.ts');
  show(await generate(arg, target, moduleName));
  return 0;
};
