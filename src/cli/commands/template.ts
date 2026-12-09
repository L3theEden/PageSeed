import { checkTemplate, initTemplate, upgradeTemplate } from '../../core/template.ts';
import { show } from '../args.ts';
import type { Command } from '../args.ts';
import { configuredModule } from '../target.ts';

export const template: Command = async ({ arg, values, usageFor }) => {
  const module = await configuredModule(values);
  const targetFlags = ['system', 'config', 'module'];
  if (arg === 'init') {
    usageFor(2, [...targetFlags, 'out']);
    if (!values.out) throw new Error('template init 需要 --out');
    console.log(`已生成模板 ${await initTemplate(values.out, module.schema)}`);
    return 0;
  }
  if (arg === 'upgrade') {
    usageFor(2, [...targetFlags, 'from', 'out', 'json']);
    if (!values.from || !values.out) throw new Error('template upgrade 需要 --from <旧xlsx> 和 --out <新xlsx>');
    show(await upgradeTemplate(values.from, values.out, module.schema));
    return 0;
  }
  const dataFile = values.data ?? module.dataFile;
  if (arg !== 'check' || !dataFile) throw new Error('template check 需要工作簿');
  usageFor(2, [...targetFlags, 'data']);
  const result = await checkTemplate(dataFile, module.schema);
  show(result);
  return result.compatible ? 0 : 1;
};
