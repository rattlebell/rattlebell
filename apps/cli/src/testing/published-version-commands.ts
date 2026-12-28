import type { BellResult } from '@rattlebell/contract/errors';

import { specDeprecation } from '@rattlebell/contract/package-document.fixtures';

import type { CommandContext } from '../command.ts';

import { deprecateCommand } from '../commands/deprecate.ts';
import { undeprecateCommand } from '../commands/undeprecate.ts';
import { unpublishCommand } from '../commands/unpublish.ts';
import { unyankCommand } from '../commands/unyank.ts';
import { yankCommand } from '../commands/yank.ts';

type PublishedVersionCommand = {
  title: string;
  run: (context: CommandContext, positionals: string[]) => Promise<BellResult<unknown>>;
  // One the command takes.
  argument: string;
  // The one that argument asks, as fakeRegistry names a route, and the body of its success.
  route: string;
  answer: unknown;
  usage: string;
  // The call with that argument, as an error names it to run again.
  commandLine: string;
};

const VERSION_PATH = '/api/v1/packages/acme__file_path/versions/1.0.0';
const DEPRECATION_PATH = '/api/v1/packages/acme__file_path/deprecation';

export const publishedVersionCommands: PublishedVersionCommand[] = [
  {
    title: 'bell unpublish',
    run: (context, positionals) => unpublishCommand.run({ options: {}, positionals: positionals }, context),
    argument: 'acme__file_path@1.0.0',
    route: `DELETE ${VERSION_PATH}`,
    answer: { name: 'acme__file_path', version: '1.0.0', state: 'unpublished' },
    usage: 'bell unpublish <name>@<version>',
    commandLine: 'bell unpublish @acme/file_path@1.0.0',
  },
  {
    title: 'bell yank',
    run: (context, positionals) =>
    {
      return yankCommand.run({ options: { message: 'Corrupts paths.' }, positionals: positionals }, context);
    },
    argument: 'acme__file_path@1.0.0',
    route: `POST ${VERSION_PATH}/yank`,
    answer: {
      name: 'acme__file_path',
      version: '1.0.0',
      yank: { message: 'Corrupts paths.', yankedAt: '2026-01-01T00:00:00.000Z' },
    },
    usage: 'bell yank <name>@<version> --message <message>',
    commandLine: 'bell yank @acme/file_path@1.0.0 --message <message>',
  },
  {
    title: 'bell unyank',
    run: (context, positionals) => unyankCommand.run({ options: {}, positionals: positionals }, context),
    argument: 'acme__file_path@1.0.0',
    route: `DELETE ${VERSION_PATH}/yank`,
    answer: { name: 'acme__file_path', version: '1.0.0', yank: null },
    usage: 'bell unyank <name>@<version>',
    commandLine: 'bell unyank @acme/file_path@1.0.0',
  },
  {
    title: 'bell deprecate',
    run: (context, positionals) =>
    {
      return deprecateCommand.run(
        { options: { message: 'No longer maintained.', successor: '@Acme/Fetch' }, positionals: positionals },
        context,
      );
    },
    argument: 'acme__file_path@<2',
    route: `POST ${DEPRECATION_PATH}`,
    answer: { name: 'acme__file_path', versions: ['1.0.0'], deprecation: specDeprecation },
    usage: 'bell deprecate <name>[@<range>] --message <text> [--successor <name>]',
    commandLine: `bell deprecate '@acme/file_path@<2' --message <text> --successor @acme/fetch`,
  },
  {
    title: 'bell undeprecate',
    run: (context, positionals) => undeprecateCommand.run({ options: {}, positionals: positionals }, context),
    argument: 'acme__file_path@<2',
    route: `DELETE ${DEPRECATION_PATH}`,
    answer: { name: 'acme__file_path', versions: ['1.0.0'], deprecation: null },
    usage: 'bell undeprecate <name>[@<range>]',
    commandLine: `bell undeprecate '@acme/file_path@<2'`,
  },
];
