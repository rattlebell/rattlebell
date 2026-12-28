import type { Advisory } from '@rattlebell/contract/advisories';
import type { BellErrorCode, BellResult } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';
import type { z } from 'zod';

import { listAffectedVersions } from '@rattlebell/contract/advisories';
import { loadEveryCursorPage } from '@rattlebell/contract/client';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { advisoriesRoutes } from '@rattlebell/contract/routes/advisories';

import type { Command, CommandContext } from '../command.ts';
import type { AdvisoryFieldTexts, ParsedAdvisoryFields } from '../lib/advisory-fields.ts';
import type { MissingRoute } from '../lib/missing-route.ts';
import type { Block, OutputReader } from '../output/blocks.ts';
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
import { formatPackageCall, parsePackageNameArgument } from '../lib/package-arguments.ts';
import { buildNoVersionReachedError } from '../lib/reached-versions.ts';
import { buildAdvisoryBlocks, buildAdvisorySection } from '../output/advisory-text.ts';
import { buildNote, buildStatus } from '../output/blocks.ts';
import { confirmFiling } from './advisory-question.ts';

export type AdvisoryLsResult = {
  name: PackageName;
  // The withdrawn ones included, the one published last first.
  advisories: Advisory[];
};

type AdvisoryChange = z.output<typeof advisoriesRoutes.changeAdvisory.request>;

const buildMissingWriteRoute = (context: CommandContext, fix: string): MissingRoute =>
{
  return { context: context, lack: 'takes no advisories yet, so nothing changed', fix: fix };
};

const buildMissingReadRoute = (context: CommandContext): MissingRoute =>
{
  return { context: context, lack: 'serves no advisories yet', fix: REGISTRY_UPDATE_FIX };
};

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
): BellResult<{ argument: TArgument; fields: ParsedAdvisoryFields; }> =>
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

// The failures of a request the registry may have carried out: its answer got lost, bell does not read it, or it names a
// fault of the registry itself.
const unknownOutcomeCodes: BellErrorCode[] = ['registry-unreachable', 'internal'];

// A code of its own, because a script may run a command again after the code of the failure.
const explainUnknownOutcome = (params: {
  context: CommandContext;
  name: PackageName;
  answer: BellResult<Advisory>;
}): BellResult<Advisory> =>
{
  if (params.answer.success || !unknownOutcomeCodes.includes(params.answer.error.code))
  {
    return params.answer;
  }

  const listCall = formatPackageCall({
    context: params.context,
    commandText: 'bell advisory ls',
    options: {},
    name: params.name,
    version: null,
  });

  return {
    success: false,
    error: {
      code: 'outcome-unknown',
      message: `${params.answer.error.message} The registry may hold the advisory already.`,
      fix:
        `Look with \`${listCall}\` whether it does before you file it again, because a second filing makes a second advisory.`,
    },
  };
};

const fileAdvisory = async (params: {
  context: CommandContext;
  filing: AdvisoryFiling;
  isConfirmed: boolean;
}): Promise<BellResult<Advisory>> =>
{
  const missingRoute = buildMissingWriteRoute(
    params.context,
    formatOtherNoticeFix(formatPackageDisplayName(params.filing.name)),
  );
  const [document, listAnswer] = await Promise.all([
    params.context.registry.packages.getPackageDocument({ name: params.filing.name }),
    loadPackageAdvisories(params.context, params.filing.name),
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
    params.filing.affected,
    document.value.versions.map((version) => version.version),
  );

  if (reachedVersions.length === 0)
  {
    const error = buildNoVersionReachedError({
      name: params.filing.name,
      rangeText: formatAffectedRanges(params.filing.affected),
      versionText: 'version',
    });

    return { success: false, error: error };
  }

  const confirmed: BellResult<null> = params.isConfirmed
    ? { success: true, value: null }
    : await confirmFiling({
      askPerson: params.context.askPerson,
      filing: params.filing,
      reachedVersions: reachedVersions,
      advisories: advisories.value,
    });

  if (!confirmed.success)
  {
    return confirmed;
  }

  const filed = await params.context.registry.advisories.fileAdvisory(params.filing);

  return explainUnknownOutcome({
    context: params.context,
    name: params.filing.name,
    answer: explainRouteNotFound(filed, missingRoute),
  });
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
        return explainRouteNotFound(
          await context.registry.advisories.changeAdvisory(change),
          buildMissingWriteRoute(context, `It holds no advisory to change either. ${REGISTRY_UPDATE_FIX}`),
        );
      },
    });
  },
  blocks: (advisory, reader) => buildOutcomeBlocks({ done: 'Changed', advisory: advisory, reader: reader }),
};

// Asks nothing, as a change does not: only a filing makes an advisory public that nobody could read before. A withdrawal
// is for good, but the advisory stays readable and can still be changed.
export const advisoryWithdrawCommand: Command<'advisory withdraw', Advisory> = {
  run: (input, context) =>
  {
    return runLoggedInCommand({
      request: parseAdvisoryIdArgument(input.positionals, commandCatalogue['advisory withdraw'].usage),
      formatCommandLine: (id) => `bell advisory withdraw ${id}`,
      context: context,
      callRegistry: async (id) =>
      {
        return explainRouteNotFound(
          await context.registry.advisories.withdrawAdvisory({ id: id }),
          buildMissingWriteRoute(context, `It holds no advisory to withdraw either. ${REGISTRY_UPDATE_FIX}`),
        );
      },
    });
  },
  blocks: (advisory, reader) => buildOutcomeBlocks({ done: 'Withdrew', advisory: advisory, reader: reader }),
};

export const advisoryLsCommand: Command<'advisory ls', AdvisoryLsResult> = {
  run: async (input, context) =>
  {
    const name = parsePackageNameArgument(input.positionals, commandCatalogue['advisory ls'].usage);

    if (!name.success)
    {
      return name;
    }

    const advisories = await explainPackageRouteNotFound(await loadPackageAdvisories(context, name.value), {
      ...buildMissingReadRoute(context),
      name: name.value,
    });

    return advisories.success
      ? { success: true, value: { name: name.value, advisories: advisories.value } }
      : advisories;
  },
  blocks: (result, reader) =>
  {
    return result.advisories.length === 0
      ? [buildNote(`${formatPackageDisplayName(result.name)} has no security advisory`)]
      : result.advisories.map((advisory) => buildAdvisorySection(advisory, reader));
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

    return explainRouteNotFound(
      await context.registry.advisories.getAdvisory({ id: id.value }),
      buildMissingReadRoute(context),
    );
  },
  blocks: (advisory, reader) =>
  {
    return [
      { kind: 'section', title: formatAdvisoryLabel(advisory), body: buildAdvisoryBlocks(advisory, reader) },
    ];
  },
};
