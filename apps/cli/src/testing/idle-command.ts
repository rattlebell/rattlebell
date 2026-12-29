import type { CommandDescription } from '@rattlebell/contract/commands';

import type { CommandEntry } from '../command.ts';

import { toCommandEntry } from '../command.ts';

// A command that does nothing, for a spec of what reads its name and its description alone.
export const buildIdleCommandEntry = (name: string, description: CommandDescription): CommandEntry =>
{
  return toCommandEntry({
    name: name,
    description: description,
    implementation: { run: () => Promise.resolve({ success: true, value: null }), blocks: () => [] },
  });
};

// A command whose first argument names a program, which takes everything behind it.
export const launchDescription = {
  group: 'packages',
  alias: 'l',
  summary: 'Launch a program of a package.',
  usage: 'bell launch [--bin <program>] [--yes] <name> [<argument>...]',
  options: {
    bin: { type: 'string', default: null, valueName: 'program', description: 'The program.' },
    yes: { type: 'boolean', default: false, description: 'Ask nothing.' },
  },
  allowPositionals: true,
  programArgumentsStart: 'first-argument',
  guide: { title: 'Launching', slug: 'launching' },
  note: null,
} as const satisfies CommandDescription;
