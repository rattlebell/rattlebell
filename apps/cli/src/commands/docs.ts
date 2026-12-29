import { basename, join } from 'node:path';

import type { DocsFormat } from '@rattlebell/contract/commands';
import type { ContractsDocument } from '@rattlebell/contract/contracts-document';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

import { commandCatalogue, DOCS_FORMATS, docsFormatChoices } from '@rattlebell/contract/commands';
import { quoteForeignText } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command, CommandContext } from '../command.ts';
import type { PackageArgument } from '../lib/package-arguments.ts';
import type { ProjectFiles } from '../lib/project-files.ts';
import type { DocsPage } from '../resolve/docs/page.ts';
import type { ContractsOrigin, LoadedContracts } from '../resolve/loaded-contracts.ts';

import { saveNewFile } from '../lib/new-file.ts';
import { loadNearestProjectFiles } from '../lib/project-files.ts';
import { buildStatus } from '../output/blocks.ts';
import { listDocsBlocks } from '../output/docs/blocks.ts';
import { formatDocsHtml } from '../output/docs/html.ts';
import { formatDocsMarkdown } from '../output/docs/markdown.ts';
import { narrowDocument } from '../resolve/docs/narrow-document.ts';
import { buildDocsPage } from '../resolve/docs/page.ts';
import { findDocsSubject, parseDocsArguments } from '../resolve/docs/subject.ts';
import { loadInstalledContracts } from '../toolchain/installed-contracts.ts';
import { loadVersionContracts } from '../toolchain/version-contracts.ts';
import { buildRunDocumentLoader } from './install.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';

const COMMAND_TEXT = 'bell docs';

export type DocsResult = {
  origin: ContractsOrigin;
  // What the document is narrowed to; null for the whole one.
  path: string | null;
  document: ContractsDocument;
  // The absolute path of the file --format wrote; null without it.
  file: string | null;
};

const docsFiles: Record<DocsFormat, { extension: string; formatPage: (page: DocsPage) => string; }> = {
  markdown: { extension: 'md', formatPage: formatDocsMarkdown },
  html: { extension: 'html', formatPage: formatDocsHtml },
};

// null for a call that writes no file.
const parseDocsFormat = (options: { format: string | null; overwrite: boolean; }): BellResult<DocsFormat | null> =>
{
  const { usage } = commandCatalogue.docs;

  if (options.format === null)
  {
    return options.overwrite
      ? {
        success: false,
        error: {
          code: 'invalid-request',
          message: '--overwrite replaces the file that --format writes, and the call holds no --format.',
          fix: `Run \`${usage}\` with --format, which takes ${docsFormatChoices}, or leave out --overwrite.`,
        },
      }
      : { success: true, value: null };
  }

  const format = DOCS_FORMATS.find((known) => known === options.format);

  return format === undefined
    ? {
      success: false,
      error: {
        code: 'invalid-request',
        message: `--format takes ${docsFormatChoices}, and got "${options.format}".`,
        fix: `Run \`${usage}\` with one of them, or leave out --format to read the document in the terminal.`,
      },
    }
    : { success: true, value: format };
};

// null where the call names no package, since the project itself is then asked, and outside a project.
const loadDecidingFiles = async (
  argument: PackageArgument | null,
  context: CommandContext,
): Promise<BellResult<ProjectFiles | null>> =>
{
  if (argument === null)
  {
    return { success: true, value: null };
  }

  const files = await loadNearestProjectFiles(context.cwd);

  return !files.success && files.error.code === 'manifest-not-found' ? { success: true, value: null } : files;
};

const loadSubjectContracts = async (
  argument: PackageArgument | null,
  context: CommandContext,
): Promise<BellResult<LoadedContracts>> =>
{
  const files = await loadDecidingFiles(argument, context);

  if (!files.success)
  {
    return files;
  }

  const subject = findDocsSubject(argument, files.value);

  switch (subject.kind)
  {
    case 'installed':
      return loadInstalledContracts({ context: context, commandText: COMMAND_TEXT, name: subject.name });
    case 'published':
      return loadVersionContracts({
        context: context,
        commandText: COMMAND_TEXT,
        name: subject.name,
        version: subject.version,
        lockfile: files.value?.lockfile ?? null,
        loadDocument: buildRunDocumentLoader(context),
        loadToolchains: buildRunToolchainLoader(context),
      });
  }
};

const narrowToPath = (document: ContractsDocument, path: string): BellResult<ContractsDocument> =>
{
  const narrowed = narrowDocument(document, path);

  if (narrowed.success)
  {
    return narrowed;
  }

  const { closestPath } = narrowed.error;
  const choiceText = closestPath === null
    ? 'Name a function, a type, or a module by its path or a part of it'
    : `Name the closest one, ${quoteForeignText(closestPath)}`;

  return {
    success: false,
    error: {
      code: 'function-not-found',
      message: `${
        formatPackageVersionDisplayName(document.name, document.version)
      } offers no function, type, or module ${quoteForeignText(path)}.`,
      fix: `${choiceText}, or leave out the path to see all the package offers.`,
    },
  };
};

const buildDocsExistsError = (filePath: string): BellError =>
{
  return {
    code: 'docs-exists',
    message: `${filePath} already exists, and bell docs never replaces a file unasked.`,
    fix: `Delete or move ${filePath}, then run the command again. To replace the file, add --overwrite to the command.`,
  };
};

export const docsCommand: Command<'docs', DocsResult> = {
  run: async (input, context) =>
  {
    const docsArguments = parseDocsArguments(input.positionals);

    if (!docsArguments.success)
    {
      return docsArguments;
    }

    const format = parseDocsFormat(input.options);

    if (!format.success)
    {
      return format;
    }

    const { path } = docsArguments.value;
    const loaded = await loadSubjectContracts(docsArguments.value.package, context);

    if (!loaded.success)
    {
      return loaded;
    }

    const { origin } = loaded.value;
    const document: BellResult<ContractsDocument> = path === null
      ? { success: true, value: loaded.value.document }
      : narrowToPath(loaded.value.document, path);

    if (!document.success)
    {
      return document;
    }

    const contracts = { origin: origin, path: path, document: document.value };

    if (format.value === null)
    {
      return { success: true, value: { ...contracts, file: null } };
    }

    const { extension, formatPage } = docsFiles[format.value];
    const filePath = join(context.cwd, `${document.value.name}-${document.value.version}.${extension}`);
    const saved = await saveNewFile({
      filePath: filePath,
      content: formatPage(buildDocsPage(contracts)),
      isReplacing: input.options.overwrite,
      buildExistsError: () => buildDocsExistsError(filePath),
    });

    return saved.success ? { success: true, value: { ...contracts, file: filePath } } : saved;
  },
  blocks: (result) =>
  {
    return result.file === null
      ? listDocsBlocks(buildDocsPage(result))
      : [buildStatus({ state: 'done', title: `Wrote ${basename(result.file)}`, lines: [result.file] })];
  },
};
