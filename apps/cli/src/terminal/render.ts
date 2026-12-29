import type { CommandJsonDocument } from '@rattlebell/contract/command-json';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

import { formatWorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

import type { CommandEvent, CommandEventActivity, CommandOutcome } from '../command.ts';
import type { Block, OutputReader } from '../output/blocks.ts';
import type { PersonView } from './draw-person.ts';

import { buildStatus, parseProse } from '../output/blocks.ts';
import { buildErrorBlocks } from '../output/error-view.ts';
import { drawPersonBlocks } from './draw-person.ts';
import { drawPlainBlocks, drawPlainError } from './draw-plain.ts';
import { stripTerminalControls } from './terminal-controls.ts';

export type TerminalOutput = {
  writeStdout: (text: string) => void;
  writeStderr: (text: string) => void;
};

// The terminal behind stdout or behind stderr.
export type TerminalScreen = {
  getColumns: () => number;
  hasColors: boolean;
};

// Writes what a run shows: each event while the command runs, then its outcome, then the notice of a newer bell as one
// more event.
export type TerminalRenderer = {
  renderEvent: (event: CommandEvent) => void;
  // Takes what the renderer keeps on the screen while the command runs off it, for a run that ends with no outcome;
  // nothing for a renderer of lines.
  close: () => void;
  // Closes the renderer before it writes.
  renderOutcome: (outcome: CommandOutcome) => void;
};

// How bell was called.
export type ProgramCall = {
  // bell, or b for a person who called it so.
  programName: string;
  // What follows the name, as a shell reads it back.
  command: string;
  isVerbose: boolean;
  platform: string;
};

// For each stream the terminal a person reads it on, null where no person does and the text is plain.
export type PersonScreens = {
  stdout: TerminalScreen | null;
  stderr: TerminalScreen | null;
};

export const buildPersonView = (screen: TerminalScreen, programName: string): PersonView =>
{
  return { columns: screen.getColumns(), hasColors: screen.hasColors, programName: programName };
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
    case 'block-notice':
      return drawPlainBlocks(event.blocks).trimEnd();
    case 'device-code':
      return `Open ${event.verificationUrl} and enter the code ${event.userCode}.`;
    case 'activity':
      return formatActivityText(event);
    case 'compiler-output':
    case 'program-output':
      return event.line;
  }
};

export const formatEventText = (event: CommandEvent): string =>
{
  return stripTerminalControls(formatUnstrippedEventText(event));
};

type FormatEvent = (event: CommandEvent) => string;

const formatPlainEvent: FormatEvent = (event) =>
{
  return `${formatEventText(event)}\n`;
};

const buildNoticeBlock = (text: string): Block =>
{
  const [firstLine = '', ...furtherLines] = text.split('\n');

  return buildStatus({ state: 'attention', title: parseProse(firstLine), lines: furtherLines.map(parseProse) });
};

// Lines that follow each other, such as those of the compiler, stand together below one blank line.
const createPersonEventFormat = (screen: TerminalScreen, programName: string): FormatEvent =>
{
  let lastKind: CommandEvent['kind'] | null = null;

  const formatLine = (event: CommandEvent): string =>
  {
    const start = lastKind === event.kind ? '' : '\n';

    return `${start}  ${formatEventText(event)}\n`;
  };

  const formatEvent: FormatEvent = (event) =>
  {
    switch (event.kind)
    {
      case 'notice':
        return drawPersonBlocks([buildNoticeBlock(event.text)], buildPersonView(screen, programName));
      case 'block-notice':
        return drawPersonBlocks(event.blocks, buildPersonView(screen, programName));
      case 'device-code':
        return drawPersonBlocks([
          buildStatus({
            state: 'attention',
            title: 'Approve this login in the browser',
            lines: [
              event.verificationUrl,
              [{ role: 'aside', text: 'Code   ' }, { role: 'input', text: event.userCode }],
            ],
          }),
        ], buildPersonView(screen, programName));
      case 'activity':
      case 'compiler-output':
      case 'program-output':
        return formatLine(event);
    }
  };

  return (event) =>
  {
    const text = formatEvent(event);
    lastKind = event.kind;

    return text;
  };
};

const createEventFormat = (screen: TerminalScreen | null, programName: string): FormatEvent =>
{
  return screen === null ? formatPlainEvent : createPersonEventFormat(screen, programName);
};

const formatAnnotationLine = (annotation: WorkflowAnnotation): string =>
{
  return `${stripTerminalControls(formatWorkflowAnnotation(annotation))}\n`;
};

// The text of a run for a person or, stream by stream, as plain lines. Events and annotations go to stderr, so stdout
// holds the outcome alone.
export const createTextRenderer = (params: {
  output: TerminalOutput;
  screens: PersonScreens;
  call: ProgramCall;
  // Whether a job of GitHub Actions reads the streams, which takes annotations.
  isActionsJob: boolean;
}): TerminalRenderer =>
{
  const formatEvent = createEventFormat(params.screens.stderr, params.call.programName);

  const buildReader = (screen: TerminalScreen | null): OutputReader =>
  {
    return {
      form: screen === null ? 'plain' : 'person',
      isVerbose: params.call.isVerbose,
      platform: params.call.platform,
    };
  };

  const drawBlocks = (blocks: Block[], screen: TerminalScreen | null): string =>
  {
    return screen === null
      ? drawPlainBlocks(blocks)
      : drawPersonBlocks(blocks, buildPersonView(screen, params.call.programName));
  };

  const renderEvent = (event: CommandEvent): void =>
  {
    params.output.writeStderr(formatEvent(event));
  };

  const renderResultOrError = (outcome: CommandOutcome): void =>
  {
    if (outcome.success)
    {
      const screen = params.screens.stdout;
      const text = drawBlocks(outcome.value.blocks(buildReader(screen)), screen);

      if (text !== '')
      {
        params.output.writeStdout(text);
      }

      if (params.isActionsJob)
      {
        outcome.value.annotations.map(formatAnnotationLine).forEach(params.output.writeStderr);
      }

      return;
    }

    const screen = params.screens.stderr;

    if (screen === null)
    {
      params.output.writeStderr(drawPlainError(outcome.error));

      return;
    }

    const blocks = buildErrorBlocks({
      error: outcome.error,
      view: outcome.view,
      command: params.call.command,
      reader: buildReader(screen),
    });

    params.output.writeStderr(drawBlocks(blocks, screen));
  };

  return {
    renderEvent: renderEvent,
    close: () => undefined,
    renderOutcome: (outcome) =>
    {
      renderResultOrError(outcome);

      if (outcome.offlineAge !== null)
      {
        renderEvent({ kind: 'notice', text: outcome.offlineAge.text });
      }
    },
  };
};

// An event of the kinds docs/json-output.md names, which hold no blocks.
const toDocumentedEvent = (event: CommandEvent): Exclude<CommandEvent, { kind: 'block-notice'; }> =>
{
  return event.kind === 'block-notice' ? { kind: 'notice', text: formatEventText(event) } : event;
};

// Each event is one JSON line on stderr, and the outcome one JSON object on stdout, error or not; JSON escapes every
// control character.
export const createJsonRenderer = (output: TerminalOutput): TerminalRenderer =>
{
  return {
    renderEvent: (event) =>
    {
      output.writeStderr(`${JSON.stringify(toDocumentedEvent(event))}\n`);
    },
    close: () => undefined,
    renderOutcome: (outcome) =>
    {
      const document: CommandJsonDocument = outcome.success
        ? { ok: true, result: outcome.value.result }
        : { ok: false, error: outcome.error };

      if (outcome.offlineAge !== null)
      {
        document.asOf = outcome.offlineAge.asOf.toISOString();
      }

      output.writeStdout(`${JSON.stringify(document)}\n`);
    },
  };
};
