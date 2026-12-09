#!/usr/bin/env node
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCommand, show } from './cli/args.ts';
import type { Command } from './cli/args.ts';
import { browser } from './cli/commands/browser.ts';
import { capture } from './cli/commands/capture.ts';
import { fill, validate } from './cli/commands/fill.ts';
import { cases, checkEnvironment, initEnvironment, list } from './cli/commands/info.ts';
import { replayLast } from './cli/commands/last.ts';
import { ledger } from './cli/commands/ledger.ts';
import { probe } from './cli/commands/probe.ts';
import { scaffold } from './cli/commands/scaffold.ts';
import { seed } from './cli/commands/seed.ts';
import { template } from './cli/commands/template.ts';

const invocationDir = process.cwd();
const projectRoot = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
if (basename(process.argv[1] ?? '') === 'pageseed') {
  process.chdir(projectRoot);
}

const commands = new Map<string, Command>([
  ['browser', browser], ['capture', capture], ['cases', cases], ['clean', ledger],
  ['doctor', checkEnvironment], ['env', initEnvironment], ['export-bundle', ledger], ['fill', fill], ['inspect', ledger],
  ['list', list], ['login', checkEnvironment], ['probe', probe], ['runs', ledger],
  ['scaffold', scaffold], ['seed', seed], ['template', template], ['validate', validate],
]);

async function main(args: string[], exactReplay = false): Promise<number> {
  const context = parseCommand(args, invocationDir, exactReplay);
  if (!context) return 0;
  if (context.command === 'last') return replayLast(context, replay => main(replay, true));
  const handler = commands.get(context.command);
  if (!handler) throw new Error(`未知命令 ${context.command}，见 --help`);
  return handler(context);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (process.argv.includes('--json')) show({ exitCode: 1, error: message });
  else console.error(message);
  process.exitCode = 1;
}
