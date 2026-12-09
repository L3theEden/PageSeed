import { readLastRun } from '../../core/last-run.ts';
import type { CommandContext } from '../args.ts';

export async function replayLast({ values, usageFor }: CommandContext, run: (args: string[]) => Promise<number>) {
  usageFor(1, ['case', 'dry-run', 'only-empty', 'json']);
  const last = await readLastRun();
  if (values['only-empty'] && last.mode !== 'fill') throw new Error('上次操作是 Seed，不能使用 --only-empty');
  const replay = [last.mode, '--system', last.system, '--env', last.env,
    '--module', last.module, '--data', last.dataFile, '--case', values.case ?? last.caseId];
  if (last.config) replay.push('--config', last.config);
  if (last.url) replay.push('--url', last.url);
  if (last.cdpUrl) replay.push('--cdp', last.cdpUrl);
  if (last.incognito) replay.push('--incognito');
  for (const flag of ['dry-run', 'only-empty', 'json'] as const) {
    if (values[flag]) replay.push(`--${flag}`);
  }
  return run(replay);
}
