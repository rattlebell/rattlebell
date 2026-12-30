import { basename, join } from 'node:path';

import type { DocsFormat } from '@rattlebell/contract/commands';
import type { ContractsDocument } from '@rattlebell/contract/contracts-document';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';

import { DOCS_FORMATS, docsFormatChoices } from '@rattlebell/contract/commands';
import { quoteForeignText } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';

import type { Command, CommandContext } from '../command.ts';
import type { PackageArgument } from '../lib/package-arguments.ts';
import type { DocsCoverage, DocsListing, DocsPage, DocsPageSource } from '../resolve/docs/page.ts';
import type { DocsArguments, DocsSubjectInstalled, DocsSubjectPublished } from '../resolve/docs/subject.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { LoadDocument } from '../resolve/resolve.ts';

import { refuseArguments } from '../command.ts';
import { parseOutputFolder, saveNewFile } from '../lib/new-file.ts';
import { findNearestProjectFiles } from '../lib/project-files.ts';
import { buildStatus } from '../output/blocks.ts';
import { listDocsBlocks, listDocsCoverageBlocks, listDocsPathBlocks } from '../output/docs/blocks.ts';
import { formatDocsHtml } from '../output/docs/html.ts';
import { formatDocsMarkdown } from '../output/docs/markdown.ts';
import { narrowDocument } from '../resolve/docs/narrow-document.ts';
import { findNewestReadableVersion } from '../resolve/docs/newest-version.ts';
import { buildDocsCoverage, buildDocsListing, buildDocsPage } from '../resolve/docs/page.ts';
import { findDocsSubject, parseDocsArguments } from '../resolve/docs/subject.ts';
import { buildNamedVersionFixes } from '../resolve/version-fixes.ts';
import {
  loadProjectContracts,
  loadServedOrBuiltContracts,
  loadVersionContracts,
} from '../toolchain/contracts-documents.ts';
import { buildRunDocumentLoader } from './install.ts';
import { buildRunToolchainLoader } from './toolchain-entry.ts';

const COMMAND_TEXT = 'bell docs';

type DocsResult = DocsPageSource & {
  // The absolute path of the file --format wrote; null without it.
  file: string | null;
};

const docsFiles: Record<DocsFormat, { extension: string; formatPage: (page: DocsPage) => string; }> = {
  markdown: { extension: 'md', formatPage: formatDocsMarkdown },
  html: { extension: 'html', formatPage: formatDocsHtml },
};

// null for a call that writes no file.
const parseDocsFormat = (
  options: { list: boolean; format: string | null; overwrite: boolean; },
): BellResult<DocsFormat | null> =>
{
  if (options.list && (options.format !== null || options.overwrite))
  {
    return refuseArguments('docs', 'A list writes no file, so leave out --format and --overwrite with --list.');
  }

  if (options.format === null)
  {
    return options.overwrite
      ? refuseArguments(
        'docs',
        `--overwrite replaces the file that --format writes, and the call holds no --format, which takes ${docsFormatChoices}.`,
      )
      : { success: true, value: null };
  }

  const format = DOCS_FORMATS.find((known) => known === options.format);

  return format === undefined
    ? refuseArguments('docs', `--format takes ${docsFormatChoices}, and got "${options.format}".`)
    : { success: true, value: format };
};

const loadInstalledContracts = (
  subject: DocsSubjectInstalled,
  context: CommandContext,
): Promise<BellResult<LoadedContracts>> =>
{
  const { name, publishedVersion } = subject;

  const build = (): Promise<BellResult<LoadedContracts>> =>
  {
    return loadProjectContracts({
      context: context,
      commandText: COMMAND_TEXT,
      crateName: name,
      workFolderName: `dependency-docs/${name}`,
    });
  };

  return publishedVersion === null
    ? build()
    : loadServedOrBuiltContracts({ context: context, name: name, version: publishedVersion }, build);
};

const loadNewestReadableVersion = async (
  loadDocument: LoadDocument,
  name: PackageName,
): Promise<BellResult<Version>> =>
{
  const document = await loadDocument(name);

  if (!document.success)
  {
    return document;
  }

  const newest = findNewestReadableVersion(document.value);

  return newest.success ? { success: true, value: newest.value.version } : newest;
};

const loadPublishedContracts = async (
  subject: DocsSubjectPublished,
  context: CommandContext,
): Promise<BellResult<LoadedContracts>> =>
{
  const { name } = subject;
  const loadDocument = buildRunDocumentLoader(context);
  const version: BellResult<Version> = subject.version === null
    ? await loadNewestReadableVersion(loadDocument, name)
    : { success: true, value: subject.version };

  if (!version.success)
  {
    return version;
  }

  return loadVersionContracts({
    context: context,
    commandText: COMMAND_TEXT,
    name: name,
    version: version.value,
    fixes: buildNamedVersionFixes(COMMAND_TEXT, name),
    loadDocument: loadDocument,
    loadToolchains: buildRunToolchainLoader(context),
  });
};

const loadSubjectContracts = async (
  argument: PackageArgument | null,
  context: CommandContext,
): Promise<BellResult<LoadedContracts>> =>
{
  const files = await findNearestProjectFiles(context.cwd);

  if (!files.success)
  {
    return files;
  }

  const subject = findDocsSubject(argument, files.value);

  switch (subject.kind)
  {
    case 'project':
      return loadProjectContracts({
        context: context,
        commandText: COMMAND_TEXT,
        crateName: null,
        workFolderName: 'docs',
      });
    case 'installed':
      return loadInstalledContracts(subject, context);
    case 'published':
      return loadPublishedContracts(subject, context);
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
  const missingText = `${
    formatPackageVersionDisplayName(document.name, document.version)
  } offers no function, type, or module ${quoteForeignText(path)}.`;

  // The author of the package chose the closest path, so the message holds it.
  return {
    success: false,
    error: {
      code: 'function-not-found',
      message: closestPath === null
        ? missingText
        : `${missingText} The closest one is ${quoteForeignText(closestPath)}.`,
      fix: `${
        closestPath === null
          ? 'Name a function, a type, or a module by its path or a part of it'
          : 'Name the closest one, which the message quotes'
      }, or leave out the path to see all the package offers.`,
    },
  };
};

// The same document and path selection for the terminal, a file and get_contracts.
export const loadDocsSource = async (
  args: DocsArguments,
  context: CommandContext,
): Promise<BellResult<DocsPageSource>> =>
{
  const loaded = await loadSubjectContracts(args.package, context);

  if (!loaded.success)
  {
    return loaded;
  }

  const { origin, document } = loaded.value;
  const selected: BellResult<ContractsDocument> = args.path === null
    ? { success: true, value: document }
    : narrowToPath(document, args.path);

  return selected.success
    ? { success: true, value: { origin: origin, path: args.path, document: selected.value } }
    : selected;
};

export const docsCommand: Command<'docs', DocsResult | DocsListing | DocsCoverage> = {
  run: async (input, context) =>
  {
    const docsArguments = parseDocsArguments(input.positionals);

    if (!docsArguments.success)
    {
      return docsArguments;
    }

    const coverage = input.options['contract-coverage'];
    const failOnMissing = input.options['fail-on-missing'];

    if (failOnMissing && !coverage)
    {
      return refuseArguments('docs', '--fail-on-missing needs --contract-coverage.');
    }

    if (coverage && (input.options.list || input.options.format !== null || input.options.overwrite))
    {
      return refuseArguments('docs', 'With --contract-coverage, leave out --list, --format and --overwrite.');
    }

    const format = parseDocsFormat(input.options);

    if (!format.success)
    {
      return format;
    }

    const output = parseOutputFolder('docs', context.cwd, input.options['output-dir']);

    if (!output.success)
    {
      return output;
    }

    if (output.value !== null && format.value === null)
    {
      return refuseArguments('docs', 'Only --format writes a file, so --output-dir needs --format.');
    }

    const loaded = await loadDocsSource(docsArguments.value, context);

    if (!loaded.success)
    {
      return loaded;
    }

    if (coverage)
    {
      return { success: true, value: buildDocsCoverage(loaded.value, failOnMissing) };
    }

    if (input.options.list)
    {
      return { success: true, value: buildDocsListing(loaded.value) };
    }

    const contracts = loaded.value;

    if (format.value === null)
    {
      return { success: true, value: { ...contracts, file: null } };
    }

    const { extension, formatPage } = docsFiles[format.value];
    const filePath = join(
      output.value ?? context.cwd,
      `${contracts.document.name}-${contracts.document.version}.${extension}`,
    );
    const saved = await saveNewFile({
      filePath: filePath,
      createParent: output.value !== null,
      content: formatPage(buildDocsPage(contracts)),
      isReplacing: input.options.overwrite,
      exists: {
        code: 'docs-exists',
        commandText: COMMAND_TEXT,
        fix:
          `Delete or move ${filePath}, then run the command again. To replace the file, add --overwrite to the command.`,
      },
    });

    return saved.success ? { success: true, value: { ...contracts, file: filePath } } : saved;
  },
  blocks: (result) =>
  {
    if ('coverage' in result)
    {
      return listDocsCoverageBlocks(result);
    }

    if ('entries' in result)
    {
      return listDocsPathBlocks(result);
    }

    return result.file === null
      ? listDocsBlocks(buildDocsPage(result))
      : [buildStatus({ state: 'done', title: `Wrote ${basename(result.file)}`, lines: [result.file] })];
  },
  exitStatus: (result) =>
  {
    if (!('coverage' in result) || !result.failOnMissing)
    {
      return 0;
    }

    const { withoutClauses, incomplete, total } = result.coverage;

    if (withoutClauses > 0)
    {
      return 2;
    }

    return incomplete > 0 || total === 0 ? 3 : 0;
  },
};
