import type { ChildProcessOutcome } from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';
import type { SourceLanguage } from '@rattlebell/contract/source-language';

import type { FormatAnswer, FormatAnswerUnformatted, FormatRun } from '../proof-system.ts';
import type { FormatterLine, PreparedTextReady } from './format-answer.ts';
import type { ToolFolders } from './project-folder.ts';
import type { ToolHost } from './tool-run.ts';

import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { formatChildProcessOutcome } from '@rattlebell/child-process/child-process';

import {
  buildAnttProject,
  formatters,
  getCopyName,
  prepareText,
  readFormatterLine,
  readFormatterRun,
  readKitModuleFolders,
  restoreText,
} from './format-answer.ts';
import { buildOutsideCauseError } from './outside-cause-error.ts';
import {
  attemptRead,
  attemptReadTolerating,
  getToolFolders,
  PROOF_KIT_FOLDER_NAME,
  writeProjectAnew,
} from './project-folder.ts';
import { buildToolEnv } from './tool-run.ts';

const ANTT_PROJECT_FILE_NAME = 'antt-project.json';

// One container at a time works on a work folder, so the formatters run one after the other. Object.keys widens the keys
// of the table to string; the table itself declares them.
const formatterOrder = Object.keys(formatters) as SourceLanguage[];

type SourceCopy = {
  language: SourceLanguage;
  // Within the folder of the copies.
  name: string;
  prepared: PreparedTextReady;
};

const buildFormatterError = (language: SourceLanguage, cause: string): BellError =>
{
  return buildOutsideCauseError({
    code: 'format-failed',
    programText: formatters[language].fileName,
    cause: cause,
  });
};

// A container would name a missing program in words of its own, so this looks before the run.
const findFormatterError = async (run: FormatRun, language: SourceLanguage): Promise<BellError | null> =>
{
  const fileName = formatters[language].fileName;
  const formatterPath = join(run.toolchain.folderPath, fileName);
  const stats = await attemptReadTolerating({
    subject: 'the formatter',
    path: formatterPath,
    toleratedSystemCodes: ['ENOENT'],
    read: () => stat(formatterPath),
  });

  if (!stats.success)
  {
    return stats.error;
  }

  if (stats.value !== null)
  {
    return null;
  }

  return {
    code: 'format-failed',
    message: `The toolchain in ${run.toolchain.folderPath} has no formatter ${fileName}.`,
    fix:
      'Pin a newer toolchain, which ships it: `bell toolchain ls` lists them, and `bell toolchain install <toolchain>` pins one. Then run the same command again.',
  };
};

// null for a toolchain without a proof kit.
const loadRecipeText = async (toolchainFolderPath: string): Promise<BellResult<string | null>> =>
{
  const recipePath = join(toolchainFolderPath, PROOF_KIT_FOLDER_NAME, 'recipe.json');

  return attemptReadTolerating({
    subject: 'the recipe of the proof kit',
    path: recipePath,
    toleratedSystemCodes: ['ENOENT'],
    read: () => readFile(recipePath, 'utf8'),
  });
};

// An error of the file system is thrown as it is.
const writeAnttProjects = async (params: {
  toolchainFolderPath: string;
  recipeText: string | null;
  copiesFolderPath: string;
  kitModulesFolderPath: string;
}): Promise<void> =>
{
  const moduleFolders = params.recipeText === null ? {} : readKitModuleFolders(params.recipeText);
  const kitModuleProjectPaths: Record<string, string> = {};

  for (const [name, relativePath] of Object.entries(moduleFolders))
  {
    const projectPath = join(params.kitModulesFolderPath, name);
    const projectText = buildAnttProject({
      toolchainFolderPath: params.toolchainFolderPath,
      name: name,
      sourceFolderPath: join(params.toolchainFolderPath, PROOF_KIT_FOLDER_NAME, 'source', relativePath),
      // No other module of the kit, since antt refuses the cycle of mounts that makes.
      moduleProjectPaths: {},
    });

    await mkdir(projectPath, { recursive: true });
    await writeFile(join(projectPath, ANTT_PROJECT_FILE_NAME), projectText);

    kitModuleProjectPaths[name] = projectPath;
  }

  await writeFile(
    join(params.copiesFolderPath, ANTT_PROJECT_FILE_NAME),
    buildAnttProject({
      toolchainFolderPath: params.toolchainFolderPath,
      name: 'sources',
      sourceFolderPath: '.',
      moduleProjectPaths: kitModuleProjectPaths,
    }),
  );
};

// Writes the copies in place of those an earlier run left.
const writeCopies = async (
  run: FormatRun,
  copies: SourceCopy[],
  folders: ToolFolders,
): Promise<BellResult<null>> =>
{
  const toolchainFolderPath = run.toolchain.folderPath;
  const hasAnttCopy = copies.some((copy) => copy.language === 'antt');
  // null without an AnTT copy; for a toolchain without a proof kit its value is null.
  const anttRecipe = hasAnttCopy ? await loadRecipeText(toolchainFolderPath) : null;

  if (anttRecipe !== null && !anttRecipe.success)
  {
    return anttRecipe;
  }

  return writeProjectAnew({
    folders: folders,
    subject: 'the sources',
    likelyCauses: `missing permissions or a full disk at ${folders.workFolderPath}`,
    write: async () =>
    {
      const kitModulesFolderPath = join(folders.workFolderPath, 'kit-modules');

      await rm(kitModulesFolderPath, { recursive: true, force: true });

      for (const copy of copies)
      {
        await writeFile(join(folders.projectFolderPath, copy.name), copy.prepared.content);
      }

      if (anttRecipe !== null)
      {
        await writeAnttProjects({
          toolchainFolderPath: toolchainFolderPath,
          recipeText: anttRecipe.value,
          copiesFolderPath: folders.projectFolderPath,
          kitModulesFolderPath: kitModulesFolderPath,
        });
      }

      return null;
    },
  });
};

// Answers the copies the formatter refused, by their names.
const runFormatter = async (params: {
  host: ToolHost;
  run: FormatRun;
  language: SourceLanguage;
  copies: SourceCopy[];
  folders: ToolFolders;
}): Promise<BellResult<ReadonlyMap<string, FormatAnswerUnformatted>>> =>
{
  const formatter = formatters[params.language];
  const copyNames = params.copies.map((copy) => copy.name);
  const knownNames = new Set(copyNames);
  const lines: FormatterLine[] = [];
  let lastLine: string | null = null;

  const started: BellResult<ChildProcessOutcome> = await params.host.startTool({
    command: [
      join(params.run.toolchain.folderPath, formatter.fileName),
      ...formatter.commandArguments,
      ...copyNames,
    ],
    folderPath: params.folders.projectFolderPath,
    env: buildToolEnv(params.host, params.folders),
    timeout: null,
    onLine: (stream, text) =>
    {
      if (stream === 'stdout')
      {
        params.run.reportLine(text, false);

        return;
      }

      const line = readFormatterLine(text, knownNames);

      lastLine = text;
      // A line on one copy is routine, a fault too: the answer for that copy or the error of the run says it.
      params.run.reportLine(text, line.kind !== 'other' && line.copyName !== null);

      if (line.kind !== 'other')
      {
        lines.push(line);
      }
    },
    toolchainFolderPath: params.run.toolchain.folderPath,
    workFolderPath: params.folders.workFolderPath,
  });

  if (!started.success)
  {
    return started;
  }

  const answers = readFormatterRun({ outcome: started.value, lines: lines, lastLine: lastLine });

  if (!answers.success)
  {
    const cause = `it ${formatChildProcessOutcome(started.value)}, and its last words are: ${answers.error}`;

    return { success: false, error: buildFormatterError(params.language, cause) };
  }

  return answers;
};

const loadFormattedCopy = async (copy: SourceCopy, folders: ToolFolders): Promise<BellResult<FormatAnswer>> =>
{
  const copyPath = join(folders.projectFolderPath, copy.name);
  const content = await attemptRead({
    subject: 'the formatted copy',
    path: copyPath,
    read: () => readFile(copyPath),
  });

  if (!content.success)
  {
    return content;
  }

  const restored = restoreText(copy.prepared, content.value);

  return restored.success
    ? { success: true, value: { kind: 'formatted', content: restored.value } }
    : { success: false, error: buildFormatterError(copy.language, restored.error) };
};

// Formats the copies, and answers each by its name.
const formatCopies = async (
  host: ToolHost,
  run: FormatRun,
  copies: SourceCopy[],
): Promise<BellResult<ReadonlyMap<string, FormatAnswer>>> =>
{
  if (copies.length === 0)
  {
    return { success: true, value: new Map() };
  }

  const usedLanguages = formatterOrder.filter((language) => copies.some((copy) => copy.language === language));

  for (const language of usedLanguages)
  {
    const formatterError = await findFormatterError(run, language);

    if (formatterError !== null)
    {
      return { success: false, error: formatterError };
    }
  }

  const folders = getToolFolders(run.workFolderPath);
  const written = await writeCopies(run, copies, folders);

  if (!written.success)
  {
    return written;
  }

  const answers = new Map<string, FormatAnswer>();

  for (const language of usedLanguages)
  {
    const refused = await runFormatter({
      host: host,
      run: run,
      language: language,
      copies: copies.filter((copy) => copy.language === language),
      folders: folders,
    });

    if (!refused.success)
    {
      return refused;
    }

    for (const [name, answer] of refused.value)
    {
      answers.set(name, answer);
    }
  }

  for (const copy of copies.filter(({ name }) => !answers.has(name)))
  {
    const formatted = await loadFormattedCopy(copy, folders);

    if (!formatted.success)
    {
      return formatted;
    }

    answers.set(copy.name, formatted.value);
  }

  return { success: true, value: answers };
};

export const formatSources = async (host: ToolHost, run: FormatRun): Promise<BellResult<FormatAnswer[]>> =>
{
  const texts = run.sources.map((source, position) =>
  {
    return {
      language: source.language,
      name: getCopyName(source.language, position),
      prepared: prepareText(source),
    };
  });
  const copies = texts.flatMap(({ language, name, prepared }): SourceCopy[] =>
  {
    return prepared.kind === 'ready' ? [{ language: language, name: name, prepared: prepared }] : [];
  });
  const copyAnswers = await formatCopies(host, run, copies);

  if (!copyAnswers.success)
  {
    return copyAnswers;
  }

  const answers = texts.map(({ name, prepared }) =>
  {
    const answer = prepared.kind === 'refused' ? prepared.answer : copyAnswers.value.get(name);

    if (answer === undefined)
    {
      throw new Error(`The copy ${name} has no answer.`);
    }

    return answer;
  });

  return { success: true, value: answers };
};
