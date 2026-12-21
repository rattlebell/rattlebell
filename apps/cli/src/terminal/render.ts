import type { CommandJsonDocument } from '@rattlebell/contract/command-json';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import type { CommandEvent, CommandEventActivity, CommandOutput } from '../command.ts';

import { stripVTControlCharacters } from 'node:util';

export type TerminalOutput = {
  writeStdout: (text: string) => void;
  writeStderr: (text: string) => void;
};

// Writes what a run shows: each event while the command runs, then its outcome.
export type TerminalRenderer = {
  renderEvent: (event: CommandEvent) => void;
  // Takes what the renderer keeps on the screen while the command runs off it, for a run that ends with no outcome;
  // nothing for a renderer of lines.
  close: () => void;
  // Closes the renderer before it writes. A renderer for a person writes the notice of a newer bell, when there is
  // one, as the last line on stderr.
  renderOutcome: (outcome: BellResult<CommandOutput>, updateNotice: string | null) => void;
};

// Every control character but the line break and the tab.
const CONTROL_CHARACTER_EXPRESSION = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu;

// A text from outside bell, such as a line of the compiler, an error of the registry, or the description of a package,
// may hold escape sequences that move the cursor or rewrite the screen, so the terminal gets its characters alone.
const stripTerminalControls = (text: string): string =>
{
  return stripVTControlCharacters(text).replace(CONTROL_CHARACTER_EXPRESSION, '');
};

const formatActivityText = (activity: CommandEventActivity): string =>
{
  if (activity.progress === null)
  {
    return activity.label;
  }

  return `${activity.label} ${activity.progress.done}/${activity.progress.total}`;
};

const formatUnstrippedEventText = (event: CommandEvent): string =>
{
  switch (event.kind)
  {
    case 'notice':
      return event.text;
    case 'device-code':
      return `Open ${event.verificationUrl} and enter the code ${event.userCode}.`;
    case 'activity':
      return formatActivityText(event);
    case 'compiler-output':
      return event.line;
  }
};

// What a renderer for a human shows for an event.
export const formatEventText = (event: CommandEvent): string =>
{
  return stripTerminalControls(formatUnstrippedEventText(event));
};

export const formatEventLine = (event: CommandEvent): string =>
{
  return `${formatEventText(event)}\n`;
};

const formatErrorText = (error: BellError): string =>
{
  return stripTerminalControls(`${error.message}

Fix prompt for an agent:
${error.fix}
`);
};

// Events go to stderr, so stdout holds the outcome alone.
export const createPlainRenderer = (output: TerminalOutput): TerminalRenderer =>
{
  return {
    renderEvent: (event) =>
    {
      output.writeStderr(formatEventLine(event));
    },
    close: () => undefined,
    renderOutcome: (outcome, updateNotice) =>
    {
      if (!outcome.success)
      {
        output.writeStderr(formatErrorText(outcome.error));
      }
      else if (outcome.value.text !== '')
      {
        output.writeStdout(`${stripTerminalControls(outcome.value.text)}\n`);
      }

      if (updateNotice !== null)
      {
        output.writeStderr(`${stripTerminalControls(updateNotice)}\n`);
      }
    },
  };
};

// Each event is one JSON line on stderr, and the outcome one JSON object on stdout, error or not; JSON escapes every
// control character.
export const createJsonRenderer = (output: TerminalOutput): TerminalRenderer =>
{
  return {
    renderEvent: (event) =>
    {
      output.writeStderr(`${JSON.stringify(event)}\n`);
    },
    close: () => undefined,
    renderOutcome: (outcome) =>
    {
      const document: CommandJsonDocument = outcome.success
        ? { ok: true, result: outcome.value.result }
        : { ok: false, error: outcome.error };

      output.writeStdout(`${JSON.stringify(document)}\n`);
    },
  };
};
