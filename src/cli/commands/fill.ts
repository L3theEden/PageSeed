import { attachedFlags, caseFlags } from '../args.ts';
import type { Command } from '../args.ts';
import { executeCases } from '../execution.ts';

export const fill: Command = async context => {
  context.usageFor(1, [...caseFlags, 'case', 'set', 'dry-run', 'record', 'param',
    ...attachedFlags, 'open-if-missing', 'trace', 'only', 'skip', 'only-empty', 'no-highlight']);
  return executeCases(context, 'fill');
};

export const validate: Command = async context => {
  context.usageFor(1, [...caseFlags, 'case', 'set', 'dry-run', 'record']);
  return executeCases(context, 'validate');
};
