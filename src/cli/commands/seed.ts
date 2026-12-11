import { caseFlags } from '../args.ts';
import type { Command } from '../args.ts';
import { executeCases } from '../execution.ts';
import { executeScenario } from './scenario.ts';

export const seed: Command = async context => {
  if (context.values.scenario !== undefined) return executeScenario(context, 'seed');
  context.usageFor(1, [...caseFlags, 'case', 'set', 'dry-run', 'record', 'param', 'all', 'copy-id']);
  return executeCases(context, 'seed');
};
