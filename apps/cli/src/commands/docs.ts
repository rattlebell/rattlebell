import { basename, join } from 'node:path';

import type { commandCatalogue, DocsFormat } from '@rattlebell/contract/commands';
import type { ContractsDocument } from '@rattlebell/contract/contracts-document';
import type { DocsCoverage } from '@rattlebell/contract/coverage-command';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { Version } from '@rattlebell/contract/versions';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

import { DOCS_FORMATS, docsFormatChoices } from '@rattlebell/contract/commands';
import { getDocsCoverageExitStatus } from '@rattlebell/contract/coverage-command';
import { quoteForeignText, toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageVersionDisplayName } from '@rattlebell/contract/names';
import { cutMessage } from '@rattlebell/contract/reported-text';

import type { Command, CommandContext, CommandOptionValues } from '../command.ts';
import type { DocsListing, DocsPage, DocsPageSource } from '../resolve/docs/page.ts';
import type {
  DocsArguments,
  DocsSubject,
  DocsSubjectInstalled,
  DocsSubjectPublished,
} from '../resolve/docs/subject.ts';
import type { LoadedContracts } from '../resolve/loaded-contracts.ts';
import type { LoadDocument } from '../resolve/resolve.ts';

import { refuseArguments } from '../command.ts';
import { parseOutputFolder, saveNewFile } from '../lib/new-file.ts';
import { findNearestProjectFiles } from '../lib/project-files.ts';
import { parseSarifPath, saveSarifReport } from '../lib/sarif-report.ts';
import { buildNote, buildStatus } from '../output/blocks.ts';
import { listDocsBlocks, listDocsCoverageBlocks, listDocsPathBlocks } from '../output/docs/blocks.ts';
import { formatCoverageSarif, listCoverageFindings } from '../output/docs/coverage.ts';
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
        '--overwrite needs --format or --sarif with --contract-coverage.',
      )
      : { success: true, value: null };
  }

  const format = DOCS_FORMATS.find((known) => known === options.format);

  return format === undefined
    ? refuseArguments('docs', `--format takes ${docsFormatChoices}, and got "${options.format}".`)
    : { success: true, value: format };
};

type DocsOutput =
  | { kind: 'coverage'; report: string | null; failOnMissing: boolean; }
  | { kind: 'list'; }
  | { kind: 'page'; format: DocsFormat | null; folder: string | null; };

// Reject incompatible outputs before looking up a package or starting the compiler.
const parseDocsOutput = (
  cwd: string,
  options: CommandOptionValues<typeof commandCatalogue.docs.options>,
): BellResult<DocsOutput> =>
{
  if (options['contract-coverage'])
  {
    if (options.list || options.format !== null || options['output-dir'] !== null)
    {
      return refuseArguments('docs', 'With --contract-coverage, leave out --list, --format and --output-dir.');
    }

    const report = parseSarifPath('docs', cwd, options);

    return report.success
      ? { success: true, value: { kind: 'coverage', report: report.value, failOnMissing: options['fail-on-missing'] } }
      : report;
  }

  if (options['fail-on-missing'] || options.sarif !== null)
  {
    const option = options['fail-on-missing'] ? '--fail-on-missing' : '--sarif';

    return refuseArguments('docs', `${option} needs --contract-coverage.`);
  }

  const format = parseDocsFormat(options);

  if (!format.success)
  {
    return format;
  }

  const folder = parseOutputFolder('docs', cwd, options['output-dir']);

  if (!folder.success)
  {
    return folder;
  }

  if (folder.value !== null && format.value === null)
  {
    return refuseArguments('docs', '--output-dir needs --format.');
  }

  return options.list
    ? { success: true, value: { kind: 'list' } }
    : { success: true, value: { kind: 'page', format: format.value, folder: folder.value } };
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

const loadSubjectContracts = (
  subject: DocsSubject,
  context: CommandContext,
): Promise<BellResult<LoadedContracts>> =>
{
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

// The same document and path selection for the terminal, a file and the MCP tools.
export const loadDocsSource = async (
  args: DocsArguments,
  context: CommandContext,
): Promise<BellResult<DocsPageSource & { projectFolder: string | null; }>> =>
{
  const files = await findNearestProjectFiles(context.cwd);

  if (!files.success)
  {
    return files;
  }

  const subject = findDocsSubject(args.package, files.value);
  const loaded = await loadSubjectContracts(subject, context);

  if (!loaded.success)
  {
    return loaded;
  }

  const { origin, document } = loaded.value;
  const selected: BellResult<ContractsDocument> = args.path === null
    ? { success: true, value: document }
    : narrowToPath(document, args.path);

  // A dependency can have origin 'project-build' too. Its file names belong to a different package.
  const projectFolder = subject.kind === 'project' ? files.value?.project.folderPath ?? null : null;

  return selected.success
    ? {
      success: true,
      value: { origin: origin, path: args.path, document: selected.value, projectFolder: projectFolder },
    }
    : selected;
};

const listCoverageAnnotations = (result: DocsCoverage): WorkflowAnnotation[] =>
{
  const title = cutMessage(`Contract coverage of ${formatPackageVersionDisplayName(result.name, result.version)}`);

  return listCoverageFindings(result).map(({ level, message, place }) =>
  {
    const annotation: WorkflowAnnotation = { level: level, title: title, message: cutMessage(message) };

    if (result.projectFolder !== undefined && place !== null)
    {
      annotation.place = {
        filePath: join(result.projectFolder, place.path),
        line: place.line,
        column: place.column,
      };
    }

    return annotation;
  });
};

export const docsCommand: Command<'docs', DocsResult | DocsListing | DocsCoverage> = {
  run: async (input, context) =>
  {
    const docsArguments = parseDocsArguments(input.positionals);

    if (!docsArguments.success)
    {
      return docsArguments;
    }

    const output = parseDocsOutput(context.cwd, input.options);

    if (!output.success)
    {
      return output;
    }

    const loaded = await loadDocsSource(docsArguments.value, context);

    if (!loaded.success)
    {
      return loaded;
    }

    const { projectFolder, ...contracts } = loaded.value;
    const selection = output.value;

    if (selection.kind === 'coverage')
    {
      const result: DocsCoverage = {
        ...buildDocsCoverage(contracts, selection.failOnMissing),
        ...(projectFolder === null ? {} : { projectFolder: projectFolder }),
      };

      if (selection.report === null)
      {
        return { success: true, value: result };
      }

      const saved = await saveSarifReport({
        command: 'docs',
        filePath: selection.report,
        overwrite: input.options.overwrite,
        content: formatCoverageSarif(result, context.bellVersion),
      });

      return saved.success ? { success: true, value: { ...result, sarifFile: selection.report } } : saved;
    }

    if (selection.kind === 'list')
    {
      return { success: true, value: buildDocsListing(contracts) };
    }

    if (selection.format === null)
    {
      return { success: true, value: { ...contracts, file: null } };
    }

    const { extension, formatPage } = docsFiles[selection.format];
    const filePath = join(
      selection.folder ?? context.cwd,
      `${contracts.document.name}-${contracts.document.version}.${extension}`,
    );
    const saved = await saveNewFile({
      filePath: filePath,
      createParent: selection.folder !== null,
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
      const blocks = listDocsCoverageBlocks(result);

      if (result.sarifFile !== undefined)
      {
        blocks.push(buildNote(`Wrote the SARIF report to ${toOneLine(result.sarifFile)}`));
      }

      return blocks;
    }

    if ('entries' in result)
    {
      return listDocsPathBlocks(result);
    }

    return result.file === null
      ? listDocsBlocks(buildDocsPage(result))
      : [buildStatus({ state: 'done', title: `Wrote ${basename(result.file)}`, lines: [result.file] })];
  },
  annotations: (result) => 'coverage' in result ? listCoverageAnnotations(result) : [],
  exitStatus: (result) => 'coverage' in result ? getDocsCoverageExitStatus(result) : 0,
};
