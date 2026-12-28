import type { Advisory } from '@rattlebell/contract/advisories';
import type { BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { z } from 'zod';

import { listAffectedVersions } from '@rattlebell/contract/advisories';
import { loadEveryCursorPage } from '@rattlebell/contract/client';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { advisoriesRoutes } from '@rattlebell/contract/routes/advisories';

import type { Command, CommandContext } from '../command.ts';
import type { AdvisoryFields, AdvisoryFieldTexts } from '../lib/advisory-fields.ts';
import type { Block, OutputReader, RichText } from '../output/blocks.ts';
import type { AdvisoryFiling } from './advisory-question.ts';

import { advisoryOptionFixes, formatAdvisoryFieldWords, parseAdvisoryFields } from '../lib/advisory-fields.ts';
import { parseAdvisoryIdArgument } from '../lib/advisory-id-argument.ts';
import { formatAffectedRanges } from '../lib/affected-ranges.ts';
import { runLoggedInCommand } from '../lib/logged-in-command.ts';
import {
  explainPackageRouteNotFound,
  explainRouteNotFound,
  formatOtherNoticeFix,
  REGISTRY_UPDATE_FIX,
} from '../lib/missing-route.ts';
import { parseOptionRequest } from '../lib/option-request.ts';
import { parsePackageNameArgument } from '../lib/package-arguments.ts';
import { buildNoVersionReachedError } from '../lib/reached-versions.ts';
import { buildAdvisoryBlocks } from '../output/advisory-text.ts';
import { buildAside, buildNote, buildStatus } from '../output/blocks.ts';
import { formatIsoTime } from '../output/format-iso-time.ts';
import { toVersionNoticeLine } from '../resolve/foreign-text.ts';
import { confirmFiling } from './advisory-question.ts';

export type AdvisoryLsResult = {
  name: PackageName;
  // The withdrawn ones included, the one published last first.
  advisories: Advisory[];
};

type AdvisoryChange = z.output<typeof advisoriesRoutes.changeAdvisory.request>;

const WRITE_LACK = 'takes no advisories yet, so nothing changed';
const READ_LACK = 'serves no advisories yet';

// Stands where the call names an advisory alone, whose package bell does not know.
const PACKAGE_PLACEHOLDER = '<name>';

const loadPackageAdvisories = (context: CommandContext, name: PackageName): Promise<BellResult<Advisory[]>> =>
{
  return loadEveryCursorPage({
    loadPage: (cursor) =>
    {
      return context.registry.advisories.listPackageAdvisories({ name: name, cursor: cursor });
    },
    pickItems: (page) => page.advisories,
  });
};

const formatAdvisoryLabel = (advisory: Advisory): string =>
{
  return `${advisory.id} for ${formatPackageDisplayName(advisory.name)}`;
};

// What filing, changing, and withdrawing show, by the word for what was done.
const buildOutcomeBlocks = (params: { done: string; advisory: Advisory; reader: OutputReader; }): Block[] =>
{
  return [
    buildStatus({
      state: 'done',
      title: `${params.done} ${formatAdvisoryLabel(params.advisory)}`,
      body: buildAdvisoryBlocks(params.advisory, params.reader),
    }),
  ];
};

// The fields of the options beside what the positional argument names.
const parseArgumentAndFields = <TArgument>(
  argument: BellResult<TArgument>,
  texts: AdvisoryFieldTexts,
): BellResult<{ argument: TArgument; fields: AdvisoryFields; }> =>
{
  if (!argument.success)
  {
    return argument;
  }

  const fields = parseAdvisoryFields(texts);

  return fields.success
    ? { success: true, value: { argument: argument.value, fields: fields.value } }
    : fields;
};

const parseFiling = (positionals: string[], texts: AdvisoryFieldTexts): BellResult<AdvisoryFiling> =>
{
  const name = parsePackageNameArgument(positionals, commandCatalogue['advisory file'].usage);
  const parsed = parseArgumentAndFields(name, texts);

  return parseOptionRequest({
    commandName: 'advisory file',
    example:
      'bell advisory file @acme/file_path --summary "A crafted path escapes the folder it is joined to." --affected ">=1.0.0 <1.4.2" --severity high',
    requiredOptions: [
      { name: 'summary', text: texts.summary, purpose: 'tells each user of the package what the weakness is' },
      { name: 'affected', text: texts.affected, purpose: 'names the versions that hold the weakness' },
      { name: 'severity', text: texts.severity, purpose: 'says how bad the weakness is' },
    ],
    fields: parsed.success
      ? {
        success: true,
        value: { details: null, aliases: [], references: [], ...parsed.value.fields, name: parsed.value.argument },
      }
      : parsed,
    schema: advisoriesRoutes.fileAdvisory.request,
    optionFixes: advisoryOptionFixes,
  });
};

const fileAdvisory = async (params: {
  context: CommandContext;
  filing: AdvisoryFiling;
  isConfirmed: boolean;
}): Promise<BellResult<Advisory>> =>
{
  const { context, filing } = params;
  const missingRoute = {
    context: context,
    lack: WRITE_LACK,
    fix: formatOtherNoticeFix(formatPackageDisplayName(filing.name)),
  };
  const [document, listAnswer] = await Promise.all([
    context.registry.packages.getPackageDocument({ name: filing.name }),
    loadPackageAdvisories(context, filing.name),
  ]);

  if (!document.success)
  {
    return document;
  }

  const advisories = explainRouteNotFound(listAnswer, missingRoute);

  if (!advisories.success)
  {
    return advisories;
  }

  const reachedVersions = listAffectedVersions(
    filing.affected,
    document.value.versions.map((version) => version.version),
  );

  if (reachedVersions.length === 0)
  {
    const error = buildNoVersionReachedError({
      name: filing.name,
      rangeText: formatAffectedRanges(filing.affected),
      versionText: 'version',
    });

    return { success: false, error: error };
  }

  const confirmed: BellResult<null> = params.isConfirmed
    ? { success: true, value: null }
    : await confirmFiling({
      askPerson: context.askPerson,
      filing: filing,
      reachedVersions: reachedVersions,
      advisories: advisories.value,
    });

  if (!confirmed.success)
  {
    return confirmed;
  }

  return explainRouteNotFound(await context.registry.advisories.fileAdvisory(filing), missingRoute);
};

export const advisoryFileCommand: Command<'advisory file', Advisory> = {
  run: (input, context) =>
  {
    return runLoggedInCommand({
      request: parseFiling(input.positionals, input.options),
      formatCommandLine: (filing) =>
      {
        return [
          'bell advisory file',
          formatPackageDisplayName(filing.name),
          ...formatAdvisoryFieldWords(input.options),
          ...(input.options.yes ? ['--yes'] : []),
        ].join(' ');
      },
      context: context,
      callRegistry: (filing) =>
      {
        return fileAdvisory({ context: context, filing: filing, isConfirmed: input.options.yes });
      },
    });
  },
  blocks: (advisory, reader) => buildOutcomeBlocks({ done: 'Filed', advisory: advisory, reader: reader }),
};

const parseChange = (positionals: string[], texts: AdvisoryFieldTexts): BellResult<AdvisoryChange> =>
{
  const id = parseAdvisoryIdArgument(positionals, commandCatalogue['advisory change'].usage);
  const parsed = parseArgumentAndFields(id, texts);

  return parseOptionRequest({
    commandName: 'advisory change',
    example: 'bell advisory change RATTLEBELL-2026-0001 --affected ">=1.0.0 <1.4.3"',
    requiredOptions: [],
    fields: parsed.success
      ? { success: true, value: { ...parsed.value.fields, id: parsed.value.argument } }
      : parsed,
    schema: advisoriesRoutes.changeAdvisory.request,
    optionFixes: advisoryOptionFixes,
  });
};

export const advisoryChangeCommand: Command<'advisory change', Advisory> = {
  run: (input, context) =>
  {
    return runLoggedInCommand({
      request: parseChange(input.positionals, input.options),
      formatCommandLine: (change) =>
      {
        return ['bell advisory change', change.id, ...formatAdvisoryFieldWords(input.options)].join(' ');
      },
      context: context,
      callRegistry: async (change) =>
      {
        return explainRouteNotFound(await context.registry.advisories.changeAdvisory(change), {
          context: context,
          lack: WRITE_LACK,
          fix: formatOtherNoticeFix(PACKAGE_PLACEHOLDER),
        });
      },
    });
  },
  blocks: (advisory, reader) => buildOutcomeBlocks({ done: 'Changed', advisory: advisory, reader: reader }),
};

export const advisoryWithdrawCommand: Command<'advisory withdraw', Advisory> = {
  run: (input, context) =>
  {
    return runLoggedInCommand({
      request: parseAdvisoryIdArgument(input.positionals, commandCatalogue['advisory withdraw'].usage),
      formatCommandLine: (id) => `bell advisory withdraw ${id}`,
      context: context,
      callRegistry: async (id) =>
      {
        return explainRouteNotFound(await context.registry.advisories.withdrawAdvisory({ id: id }), {
          context: context,
          lack: WRITE_LACK,
          fix: formatOtherNoticeFix(PACKAGE_PLACEHOLDER),
        });
      },
    });
  },
  blocks: (advisory, reader) => buildOutcomeBlocks({ done: 'Withdrew', advisory: advisory, reader: reader }),
};

// The words of the author come last, so a long summary moves no column of bell.
const ADVISORY_COLUMNS = ['Id', 'Severity', 'Affected', 'Published', 'Withdrawn', 'Summary'];

export const advisoryLsCommand: Command<'advisory ls', AdvisoryLsResult> = {
  run: async (input, context) =>
  {
    const name = parsePackageNameArgument(input.positionals, commandCatalogue['advisory ls'].usage);

    if (!name.success)
    {
      return name;
    }

    const advisories = await explainPackageRouteNotFound(await loadPackageAdvisories(context, name.value), {
      context: context,
      name: name.value,
      lack: READ_LACK,
      fix: REGISTRY_UPDATE_FIX,
    });

    return advisories.success
      ? { success: true, value: { name: name.value, advisories: advisories.value } }
      : advisories;
  },
  blocks: (result, reader) =>
  {
    if (result.advisories.length === 0)
    {
      return [buildNote(`${formatPackageDisplayName(result.name)} has no security advisory`)];
    }

    const rows = result.advisories.map((advisory): RichText[] =>
    {
      return [
        advisory.id,
        advisory.severity,
        formatAffectedRanges(advisory.affected),
        formatIsoTime(advisory.publishedAt, reader),
        advisory.withdrawnAt === null ? buildAside('-') : formatIsoTime(advisory.withdrawnAt, reader),
        toVersionNoticeLine(advisory.summary),
      ];
    });

    return [{ kind: 'table', header: ADVISORY_COLUMNS, rows: rows }];
  },
};

export const advisoryInfoCommand: Command<'advisory info', Advisory> = {
  run: async (input, context) =>
  {
    const id = parseAdvisoryIdArgument(input.positionals, commandCatalogue['advisory info'].usage);

    if (!id.success)
    {
      return id;
    }

    return explainRouteNotFound(await context.registry.advisories.getAdvisory({ id: id.value }), {
      context: context,
      lack: READ_LACK,
      fix: REGISTRY_UPDATE_FIX,
    });
  },
  blocks: (advisory, reader) =>
  {
    return [
      { kind: 'section', title: formatAdvisoryLabel(advisory), body: buildAdvisoryBlocks(advisory, reader) },
    ];
  },
};
