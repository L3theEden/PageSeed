import { formatTable } from '../../core/console-table.ts';
import { loadEnvironments } from '../../core/environment.ts';
import { diffProbeSnapshots, readProbeSnapshot, saveProbeSnapshot } from '../../core/probe-snapshot.ts';
import { probePage } from '../../core/probe.ts';
import { resolveEnvironmentByUrl } from '../../core/route.ts';
import { systems } from '../../systems/registry.ts';
import { attachedFlags, environmentFlags, show } from '../args.ts';
import type { Command } from '../args.ts';
import { attachedUrl } from '../target.ts';

export const probe: Command = async ({ values, usageFor }) => {
  usageFor(1, [...environmentFlags, ...attachedFlags, 'scope', 'no-frames', 'save', 'diff', 'json']);
  const url = attachedUrl(values);
  if (!url) throw new Error('probe 需要 --url 或 --url-clip');
  if (values.scope !== undefined && !values.scope.trim()) throw new Error('--scope 不能为空');
  const config = await loadEnvironments(values.config);
  const { system, environment } = resolveEnvironmentByUrl(url, config, values);
  const cdpUrl = values.cdp ?? environment.cdpUrl;
  if (!cdpUrl) throw new Error('附着操作需要 --cdp 或环境的 cdpUrl');
  const baseline = values.diff ? await readProbeSnapshot(values.diff) : undefined;
  const metadata = await probePage({
    environment, patterns: [...(systems.get(system)?.values() ?? [])].flatMap(module => module.urlPatterns ?? []),
    attach: { url, cdpUrl, incognito: values.incognito, title: values.title, timeoutMs: environment.timeoutMs },
    scope: values.scope, noFrames: values['no-frames'],
  });
  const diff = baseline && values.diff ? diffProbeSnapshots(values.diff, baseline, metadata) : undefined;
  const saved = values.save ? await saveProbeSnapshot(values.save, metadata) : undefined;
  if (values.json) show(diff ? { ...metadata, diff } : metadata);
  else {
    console.log(`${metadata.title ?? '页面'} ${metadata.pathname}`);
    console.log(formatTable(['控件', '角色', '标签', 'name', 'data-testid', 'iframe'],
      metadata.controls.map(control => [control.tag, control.role, control.label, control.name, control.testId, control.framePath?.join(' / ')])));
    console.log(`建议路由 ${metadata.urlPattern}，表单 ${metadata.forms.length} 个，校验区域 ${metadata.validationRegions.length} 个`);
    if (diff) show(diff);
    if (saved) console.log(`已保存结构快照 ${saved}`);
  }
  return 0;
};
