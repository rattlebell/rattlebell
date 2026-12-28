import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { PRODUCTION_ORIGIN } from '@rattlebell/contract/site';
import { describe, expect, it } from 'vitest';

import type { CommandEntry } from './command.ts';

import { commands } from './commands/index.ts';
import { parseProse } from './output/blocks.ts';
import { getSpecValue } from './testing/bell-result.ts';
import { parseSpecLine } from './testing/command-line.ts';

const rootFolder = join(import.meta.dirname, '../../..');
const pluginFolder = join(rootFolder, 'plugins/rattlebell');
const skill = await readFile(join(pluginFolder, 'skills/rattlebell/SKILL.md'), 'utf8');

const loadJsonFile = async (path: string): Promise<unknown> =>
{
  return JSON.parse(await readFile(path, 'utf8'));
};

const canTakeOptions = (command: CommandEntry, options: string[]): boolean =>
{
  return parseSpecLine([...command.name.split(' '), ...options], commands).success;
};

const skillSpans = parseProse(skill);
const skillCalls = skillSpans.flatMap((span) => span.role === 'command' ? [span.words.split(' ')] : []);
// Such as bell --version, which names no command.
const callsWithoutCommand = skillCalls.filter((argv) => argv.every((word) => word.startsWith('-')));
const callsOfCommand = skillCalls.filter((argv) => !callsWithoutCommand.includes(argv));
const optionsAlone = skillSpans
  .flatMap((span) => span.role === 'input' ? [span.text.split(' ')] : [])
  .filter((argv) => argv[0]?.startsWith('-'));

describe('the plugin of Claude Code', () =>
{
  it('keeps the names a user installs it by, rattlebell@rattlebell', async () =>
  {
    expect(await loadJsonFile(join(rootFolder, '.claude-plugin/marketplace.json'))).toMatchObject({
      name: 'rattlebell',
      plugins: [{ name: 'rattlebell' }],
    });
    expect(await loadJsonFile(join(pluginFolder, '.claude-plugin/plugin.json'))).toMatchObject({ name: 'rattlebell' });
  });

  it('brings the MCP server of the registry alone, with no header and no key', async () =>
  {
    expect(await loadJsonFile(join(pluginFolder, '.mcp.json'))).toEqual({
      mcpServers: { registry: { type: 'http', url: `${PRODUCTION_ORIGIN}/mcp` } },
    });
  });

  // Claude Code copies the whole folder to each user, and would install the dependencies of a package.json in it.
  it('holds its three files and nothing else', async () =>
  {
    const entries = await readdir(pluginFolder, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => !entry.isDirectory());
    const filePaths = files.map((file) => join(file.parentPath, file.name));

    expect(filePaths.toSorted()).toEqual([
      join(pluginFolder, '.claude-plugin/plugin.json'),
      join(pluginFolder, '.mcp.json'),
      join(pluginFolder, 'skills/rattlebell/SKILL.md'),
    ]);
  });
});

describe('the skill of the plugin', () =>
{
  it('names the command of each workflow', () =>
  {
    const commandWords = callsOfCommand.map((argv) => argv[0]);

    expect(commandWords).toEqual(
      expect.arrayContaining(['init', 'add', 'install', 'build', 'check', 'prove', 'publish']),
    );
  });

  // The skill reaches its users before the next release of bell does. So a failure after a rename asks for the old name
  // back in the catalogue, not for the new one in the skill. And bell run and bell x hand every option behind the name to
  // the program without an error, so an argument for a program is an option of bell in the wrong place.
  it.each(callsOfCommand.map((argv) => ({ argv: argv })))('names a call bell takes in $argv', ({ argv }) =>
  {
    expect(getSpecValue(parseSpecLine(argv, commands)).input.programArguments).toEqual([]);
  });

  it('shows that an option of bell stands before the name of a program', () =>
  {
    expect(callsOfCommand).toEqual(expect.arrayContaining([['run', '--json', '<name>'], ['x', '--json', '<name>']]));
  });

  // A call without a command, such as bell --help, holds global options, which every command takes. An option alone
  // belongs to the command the text speaks of.
  it('names only options bell has, in a call without a command and alone', () =>
  {
    const unknownCalls = callsWithoutCommand.filter((argv) =>
    {
      return !commands.every((command) => canTakeOptions(command, argv));
    });
    const unknownOptions = optionsAlone.filter((argv) =>
    {
      return !commands.some((command) => canTakeOptions(command, argv));
    });

    expect({ calls: unknownCalls, options: unknownOptions }).toEqual({ calls: [], options: [] });
  });

  // parseProse gives a fenced block as one text, so a call in it would go unread.
  it('holds no fenced block', () =>
  {
    expect(skill).not.toMatch(/^\s*(```|~~~)/mu);
  });
});
