import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { FormatResultStdin } from '@rattlebell/contract/format-command';
import type { SourceLanguage } from '@rattlebell/contract/source-language';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';
import type {
  FormatAnswer,
  FormatAnswerUnformatted,
  SourceText,
  SourceTextPlace,
} from '@rattlebell/proof-system/proof-system';

import type { Command, CommandContext } from '../command.ts';
import type { Block, NextStep } from '../output/blocks.ts';
import type { FileChange, FileWrite, FormatResultProject } from '../resolve/format-outcome.ts';
import type { OpenedFormatRun } from '../toolchain/project-run.ts';

import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { collectEachResult } from '@rattlebell/contract/errors';
import { quoteForeignText, toOneLine } from '@rattlebell/contract/foreign-text';
import { getFormatExitStatus } from '@rattlebell/contract/format-command';
import { cutMessage } from '@rattlebell/contract/reported-text';
import { findSourceLanguage, sourceExtensionChoices } from '@rattlebell/contract/source-language';

import { refuseArguments } from '../command.ts';
import {
  ABSENT_SYSTEM_CODES,
  attemptFileSystemCallTolerating,
  replaceFileKeepingAttributes,
} from '../lib/file-system.ts';
import { formatCount } from '../lib/format-count.ts';
import { formatSourceDiff } from '../lib/format-diff.ts';
import { formatNumber } from '../lib/format-number.ts';
import { loadSourceFiles } from '../lib/source-files.ts';
import { runInStoreWorkFolder } from '../lib/work-folder.ts';
import { buildAside, buildNext, buildStatus, parseAsideProse } from '../output/blocks.ts';
import { formatSourceMessage, formatSourcePlace, splitForeignLines } from '../resolve/answer-text.ts';
import { buildProjectFormatResult, isSameContent, joinFormatAnswers } from '../resolve/format-outcome.ts';
import { openFormatRun } from '../toolchain/project-run.ts';

type FormatResult = FormatResultProject | FormatResultStdin;

type FormatMode = 'write' | 'check' | 'diff';

type FormatRequestProject = {
  source: 'project';
};

type FormatRequestStdin = {
  source: 'stdin';
  // What an error calls the text.
  name: string;
  language: SourceLanguage;
};

type FormatRequest = FormatRequestProject | FormatRequestStdin;

const COMMAND_TEXT = 'bell fmt';

const PROOF_KIT_COMMAND_TEXT = 'bell toolchain install --proof-kit';

const parseFormatRequest = (isStdin: boolean, positionals: string[]): BellResult<FormatRequest> =>
{
  const [fileName, ...others] = positionals;

  if (!isStdin)
  {
    return fileName === undefined
      ? { success: true, value: { source: 'project' } }
      : refuseArguments(
        'fmt',
        `${COMMAND_TEXT} formats every source of the project and takes a file name only with --stdin, but got ${
          quoteForeignText(positionals.join(' '))
        }.`,
      );
  }

  if (fileName === undefined)
  {
    return { success: true, value: { source: 'stdin', name: 'stdin', language: 'rattle' } };
  }

  if (others.length > 0)
  {
    return refuseArguments(
      'fmt',
      `${COMMAND_TEXT} --stdin takes one file name at most, but got ${quoteForeignText(positionals.join(' '))}.`,
    );
  }

  const language = findSourceLanguage(fileName);

  return language === null
    ? refuseArguments(
      'fmt',
      `${COMMAND_TEXT} --stdin takes the name of a file that ends with ${sourceExtensionChoices}, but got ${
        quoteForeignText(fileName)
      }.`,
    )
    : { success: true, value: { source: 'stdin', name: fileName, language: language } };
};

const formatTexts = (params: {
  context: CommandContext;
  opened: OpenedFormatRun;
  sources: SourceText[];
}): Promise<BellResult<FormatAnswer[]>> =>
{
  return runInStoreWorkFolder({
    store: params.context.store,
    jobName: 'format',
    run: (workFolderPath) =>
    {
      return params.opened.proofSystem.formatSources({
        ...params.opened.run,
        workFolderPath: workFolderPath,
        sources: params.sources,
      });
    },
  });
};

const hasProofKit = (opened: OpenedFormatRun): boolean =>
{
  return opened.run.toolchain.integrities.proofKitIntegrity !== null;
};

const saveFormattedFile = async (projectFolderPath: string, change: FileChange): Promise<BellResult<FileWrite>> =>
{
  const filePath = join(projectFolderPath, change.path);
  const current = await attemptFileSystemCallTolerating({
    action: 'read',
    path: filePath,
    toleratedSystemCodes: ABSENT_SYSTEM_CODES,
    call: async () =>
    {
      const stats = await lstat(filePath);

      // A link that took the place of the file meanwhile is none of its sources.
      return stats.isFile() ? { content: await readFile(filePath), stats: stats } : null;
    },
  });

  if (!current.success)
  {
    return current;
  }

  if (current.value !== null && isSameContent(current.value.content, change.formattedContent))
  {
    return { success: true, value: { path: change.path, outcome: 'formatted-meanwhile' } };
  }

  if (current.value === null || !isSameContent(current.value.content, change.content))
  {
    return { success: true, value: { path: change.path, outcome: 'changed-meanwhile' } };
  }

  const replaced = await replaceFileKeepingAttributes({
    filePath: filePath,
    content: change.formattedContent,
    stats: current.value.stats,
  });

  return replaced.success ? { success: true, value: { path: change.path, outcome: 'written' } } : replaced;
};

const formatProject = async (params: {
  context: CommandContext;
  opened: OpenedFormatRun;
  mode: FormatMode;
}): Promise<BellResult<FormatResultProject>> =>
{
  const files = await loadSourceFiles(params.opened.project.folderPath);

  if (!files.success)
  {
    return files;
  }

  const buildResult = (joined: ReturnType<typeof joinFormatAnswers>, writes: FileWrite[]): FormatResultProject =>
  {
    const result = buildProjectFormatResult({
      projectFolder: params.opened.project.folderPath,
      isCheck: params.mode !== 'write',
      hasProofKit: hasProofKit(params.opened),
      fileCount: files.value.length,
      joined: joined,
      writes: writes,
    });

    if (params.mode === 'diff')
    {
      result.diff = joined.changes.map(formatSourceDiff).join('');
    }

    return result;
  };

  if (files.value.length === 0)
  {
    return { success: true, value: buildResult(joinFormatAnswers([], []), []) };
  }

  params.context.report({
    kind: 'activity',
    label: `${params.mode === 'write' ? 'Formatting' : 'Checking the format of'} ${
      formatCount(files.value.length, 'file', 'files')
    }`,
    progress: null,
  });

  const answers = await formatTexts({
    context: params.context,
    opened: params.opened,
    sources: files.value,
  });

  if (!answers.success)
  {
    return answers;
  }

  const joined = joinFormatAnswers(files.value, answers.value);
  const writes = await collectEachResult(
    params.mode === 'write' ? joined.changes : [],
    (change) => saveFormattedFile(params.opened.project.folderPath, change),
  );

  if (!writes.success)
  {
    return writes;
  }

  return { success: true, value: buildResult(joined, writes.value) };
};

const formatPlacedMessage = (path: string, place: SourceTextPlace | null, message: string): string =>
{
  const placeText = place === null ? toOneLine(path) : formatSourcePlace({ path: path, ...place });

  return `${placeText}: ${formatSourceMessage(message)}`;
};

const buildUnformattedTextError = (params: {
  answer: FormatAnswerUnformatted;
  request: FormatRequestStdin;
  opened: OpenedFormatRun;
}): BellError =>
{
  switch (params.answer.kind)
  {
    case 'rejected':
      return {
        code: 'format-failed',
        message: `The formatter refuses the text: ${
          formatPlacedMessage(params.request.name, params.answer.place, params.answer.message)
        }`,
        fix: `Fix ${
          params.answer.place === null ? 'what the message names' : 'the text at the place the message names'
        }, then run \`${COMMAND_TEXT} --stdin\` on it again.`,
      };
    case 'unsupported':
      return {
        code: 'format-failed',
        message: `The formatter cannot format the text: ${
          formatPlacedMessage(params.request.name, null, params.answer.message)
        }`,
        fix: hasProofKit(params.opened)
          ? 'Leave the text as it is: the formatter of the pinned toolchain lacks what the message names.'
          : `Run \`${PROOF_KIT_COMMAND_TEXT}\` in ${params.opened.project.folderPath}, since the formatter knows more operators with the proof kit, then run \`${COMMAND_TEXT} --stdin\` on the text again.`,
      };
  }
};

const formatStdin = async (params: {
  context: CommandContext;
  opened: OpenedFormatRun;
  request: FormatRequestStdin;
  mode: FormatMode;
}): Promise<BellResult<FormatResultStdin>> =>
{
  const content = await params.context.loadStdin();
  const answers = await formatTexts({
    context: params.context,
    opened: params.opened,
    sources: [{ language: params.request.language, content: content }],
  });

  if (!answers.success)
  {
    return answers;
  }

  const [answer] = answers.value;

  if (answer === undefined)
  {
    throw new Error('The formatter gave no answer for the text on stdin.');
  }

  if (answer.kind !== 'formatted')
  {
    return {
      success: false,
      error: buildUnformattedTextError({ answer: answer, request: params.request, opened: params.opened }),
    };
  }

  return {
    success: true,
    value: {
      source: 'stdin',
      isCheck: params.mode !== 'write',
      ...(params.mode === 'diff'
        ? { diff: formatSourceDiff({ path: params.request.name, content: content, formattedContent: answer.content }) }
        : {}),
      isChanged: !isSameContent(content, answer.content),
      // Unlike a TextDecoder, it keeps a byte order mark.
      text: Buffer.from(answer.content).toString('utf8'),
    },
  };
};

const buildSummaryBlock = (result: FormatResultProject): Block | null =>
{
  const fileText = formatCount(result.fileCount, 'file', 'files');
  const changedCount = result.changed.length;

  if (result.fileCount === 0)
  {
    return buildStatus({
      state: 'done',
      title: 'Nothing to format',
      lines: [buildAside('The project holds no Rattle and no AnTT source')],
    });
  }

  if (changedCount > 0)
  {
    return buildStatus({
      state: result.isCheck ? 'broken' : 'done',
      title: result.isCheck
        ? `${formatNumber(changedCount)} of ${fileText} ${changedCount === 1 ? 'is' : 'are'} not formatted`
        : `Formatted ${formatNumber(changedCount)} of ${fileText}`,
      lines: result.changed.map(toOneLine),
    });
  }

  const formattedCount = result.fileCount - result.failed.length - result.skipped.length;

  if (formattedCount === 0)
  {
    return null;
  }

  return buildStatus({
    state: 'done',
    title: formattedCount === result.fileCount
      ? 'Every file is formatted'
      : `${formatNumber(formattedCount)} of ${fileText} ${formattedCount === 1 ? 'is' : 'are'} formatted`,
    detail: formattedCount === result.fileCount ? buildAside(fileText) : null,
  });
};

const listLeftFileBlocks = (result: FormatResultProject): Block[] =>
{
  const rejectedLines = result.failed.flatMap((file) =>
  {
    return file.kind === 'rejected' ? [formatPlacedMessage(file.path, file.place, file.message)] : [];
  });
  const changedPaths = result.failed.flatMap((file) => file.kind === 'changed-meanwhile' ? [toOneLine(file.path)] : []);
  const skippedLines = result.skipped.map((file) => formatPlacedMessage(file.path, null, file.message));
  const kitLines = result.skipped.length === 0 || result.hasProofKit
    ? []
    : [parseAsideProse(`The proof kit of the toolchain may help: run \`${PROOF_KIT_COMMAND_TEXT}\``)];
  const statuses = [
    {
      state: 'broken' as const,
      title: `The formatter refuses ${formatCount(rejectedLines.length, 'file', 'files')}`,
      lines: rejectedLines,
    },
    {
      state: 'attention' as const,
      title: `${formatCount(changedPaths.length, 'file', 'files')} changed meanwhile, so another run has to format ${
        changedPaths.length === 1 ? 'it' : 'them'
      }`,
      lines: changedPaths,
    },
    {
      state: 'attention' as const,
      title: `The formatter skips ${formatCount(result.skipped.length, 'file', 'files')}`,
      lines: [...skippedLines, ...kitLines],
    },
  ];

  return statuses.filter((status) => status.lines.length > 0).map((status) => buildStatus(status));
};

const listNextSteps = (result: FormatResultProject): NextStep[] =>
{
  const isRunLeft = (result.isCheck && result.changed.length > 0)
    || result.failed.some((file) => file.kind === 'changed-meanwhile');

  return isRunLeft ? [{ command: 'fmt', text: 'format what is left' }] : [];
};

const listProjectBlocks = (result: FormatResultProject): Block[] =>
{
  const summary = buildSummaryBlock(result);

  return [
    ...(summary === null ? [] : [summary]),
    ...listLeftFileBlocks(result),
    buildNext(...listNextSteps(result)),
  ];
};

// A check leaves the source in place. A write or a text on stdin has no stable position to show in a pull request.
const listFormatAnnotations = (result: FormatResult): WorkflowAnnotation[] =>
{
  if (result.source !== 'project' || !result.isCheck)
  {
    return [];
  }

  const annotations: WorkflowAnnotation[] = [];

  for (const file of result.failed)
  {
    if (file.kind === 'rejected')
    {
      const problem: WorkflowAnnotation = {
        level: 'error',
        title: `Formatter refused ${toOneLine(file.path)}`,
        message: splitForeignLines(cutMessage(file.message)).join('\n'),
      };

      if (file.place !== null)
      {
        problem.place = { filePath: join(result.projectFolder, file.path), ...file.place };
      }

      annotations.push(problem);
    }
  }

  for (const { path, line } of result.firstDifferences ?? [])
  {
    annotations.push({
      level: 'error',
      title: 'File needs formatting',
      message: 'Run `bell fmt` to format the project.',
      place: { filePath: join(result.projectFolder, path), line: line, column: 1 },
    });
  }

  for (const file of result.skipped)
  {
    annotations.push({
      level: 'warning',
      title: `Formatter skipped ${toOneLine(file.path)}`,
      message: splitForeignLines(cutMessage(file.message)).join('\n'),
    });
  }

  return annotations;
};

export const fmtCommand: Command<'fmt', FormatResult> = {
  run: async (input, context) =>
  {
    const request = parseFormatRequest(input.options.stdin, input.positionals);

    if (!request.success)
    {
      return request;
    }

    const opened = await openFormatRun({ context: context, commandText: COMMAND_TEXT });

    if (!opened.success)
    {
      return opened;
    }

    const mode: FormatMode = input.options.diff ? 'diff' : input.options.check ? 'check' : 'write';

    switch (request.value.source)
    {
      case 'project':
      {
        const result = await formatProject({ context: context, opened: opened.value, mode: mode });

        if (result.success && mode === 'diff')
        {
          // Keep the patch alone on stdout, even where another file needs attention.
          const notices = listLeftFileBlocks(result.value);

          if (notices.length > 0)
          {
            context.report({ kind: 'block-notice', blocks: notices });
          }
        }

        return result;
      }
      case 'stdin':
        return formatStdin({ context: context, opened: opened.value, request: request.value, mode: mode });
    }
  },
  blocks: (result) =>
  {
    if (result.diff !== undefined)
    {
      return [{ kind: 'verbatim', text: result.diff }];
    }

    switch (result.source)
    {
      case 'project':
        return listProjectBlocks(result);
      case 'stdin':
        return result.isCheck ? [] : [{ kind: 'verbatim', text: result.text }];
    }
  },
  annotations: listFormatAnnotations,
  exitStatus: getFormatExitStatus,
};
