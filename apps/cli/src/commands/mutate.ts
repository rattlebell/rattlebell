import type { BellResult } from '@rattlebell/contract/errors';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

import type { Command } from '../command.ts';
import type { BarPart, Block, OutputReader, RichText, StatusState } from '../output/blocks.ts';
import type {
  ListedMutant,
  MutantOutcome,
  MutateResult,
  MutationKind,
  MutationList,
  MutationReport,
  MutationShard,
  ReportedMutant,
  UnmutatedFunction,
} from '../resolve/mutation/mutant.ts';

import { join } from 'node:path';

import { CHILD_PROCESS_TIMEOUT_MAX_SECONDS } from '@rattlebell/child-process/child-process';
import { DEFAULT_MUTATE_TIMEOUT_SECONDS, MUTATION_KINDS, mutationKindChoices } from '@rattlebell/contract/commands';
import { PROVING_COMPILER_TARGET } from '@rattlebell/contract/compilers';
import { toOneLine } from '@rattlebell/contract/foreign-text';
import { buildPositiveIntegerTextSchema } from '@rattlebell/contract/integer-text';
import { cutMessage } from '@rattlebell/contract/reported-text';

import { refuseArguments } from '../command.ts';
import { formatCount } from '../lib/format-count.ts';
import { parsePositiveIntegerOption } from '../lib/positive-integer-option.ts';
import { parseSarifPath, saveSarifReport } from '../lib/sarif-report.ts';
import { buildAside, buildNote, buildStatus, listBarParts, parseAsideProse } from '../output/blocks.ts';
import { formatSarif } from '../output/sarif.ts';
import { formatSourceMessage, formatSourcePlace } from '../resolve/answer-text.ts';
import { getMutateExitStatus } from '../resolve/mutation/mutate-result.ts';
import {
  LIST_MUTATIONS_COMMAND_TEXT,
  listProjectMutations,
  MUTATE_COMMAND_TEXT,
  mutateProject,
} from '../toolchain/mutation-run.ts';
import { openBuildRun, openProofRun, runProjectCommand } from '../toolchain/project-run.ts';

// Far above what any project holds.
const MUTANT_COUNT_MAX = 1_000_000;

const SOURCE_TEXT_MAX_LENGTH = 60;

const shardNumber = buildPositiveIntegerTextSchema(MUTANT_COUNT_MAX);

const parseKinds = (values: string[] | null): BellResult<MutationKind[] | null> =>
{
  if (values === null)
  {
    return { success: true, value: null };
  }

  const kinds = new Set<MutationKind>();

  for (const value of values)
  {
    const kind = MUTATION_KINDS.find((choice) => choice === value);

    if (kind === undefined)
    {
      return refuseArguments('mutate', `--kind takes ${mutationKindChoices}. Got: ${value}.`);
    }

    kinds.add(kind);
  }

  return { success: true, value: [...kinds] };
};

const parseShard = (text: string | null): BellResult<MutationShard | null> =>
{
  if (text === null)
  {
    return { success: true, value: null };
  }

  const [indexText, countText, extra] = text.split('/');
  const index = shardNumber.safeParse(indexText);
  const count = shardNumber.safeParse(countText);

  if (extra !== undefined || !index.success || !count.success || index.data > count.data)
  {
    return refuseArguments(
      'mutate',
      `--shard takes an index and a count, such as 1/3, with 1 <= index <= count <= ${MUTANT_COUNT_MAX}. Got: ${text}.`,
    );
  }

  return { success: true, value: { index: index.data, count: count.data } };
};

type MutantState = MutantOutcome['state'] | 'untried';

const barLooks: Record<MutantState, Pick<BarPart, 'role' | 'label'>> = {
  'caught': { role: 'done', label: 'caught' },
  'survived': { role: 'broken', label: 'survived' },
  'undecided': { role: 'attention', label: 'undecided' },
  'not-compiled': { role: 'aside', label: 'not compiled' },
  'untried': { role: 'aside', label: 'untried' },
};

const sectionTitles: Record<MutantOutcome['state'], string> = {
  'caught': 'Caught',
  'survived': 'Survived',
  'undecided': 'Undecided',
  'not-compiled': 'Not compiled',
};

const listMutantsIn = (result: MutateResult, state: MutantState): ReportedMutant[] =>
{
  return result.mutants.filter((mutant) => (mutant.outcome?.state ?? 'untried') === state);
};

// A replaced body can be long, and its place names it well enough.
const formatSourceText = (text: string): string =>
{
  const characters = [...toOneLine(text)];

  return characters.length > SOURCE_TEXT_MAX_LENGTH
    ? `${characters.slice(0, SOURCE_TEXT_MAX_LENGTH - 1).join('')}…`
    : characters.join('');
};

const formatEdit = (mutant: ReportedMutant): string =>
{
  const original = formatSourceText(mutant.original);
  const replacement = formatSourceText(mutant.replacement);

  return replacement === '' ? `\`${original}\` was left out` : `\`${original}\` became \`${replacement}\``;
};

const formatChange = (mutant: ReportedMutant): string =>
{
  return `${formatSourcePlace(mutant.place)} in ${toOneLine(mutant.functionPath)}: ${formatEdit(mutant)}`;
};

const formatOutcomeText = (outcome: MutantOutcome): string | null =>
{
  switch (outcome.state)
  {
    case 'caught':
    {
      const placeText = outcome.place === null ? '' : `${formatSourcePlace(outcome.place)}: `;

      return `${placeText}${formatSourceMessage(outcome.message)}`;
    }
    case 'survived':
      return null;
    case 'not-compiled':
    case 'undecided':
      return formatSourceMessage(outcome.message);
  }
};

const listMutantSection = (result: MutateResult, state: MutantOutcome['state']): Block[] =>
{
  const lines = listMutantsIn(result, state).map((mutant) =>
  {
    const outcomeText = mutant.outcome === null ? null : formatOutcomeText(mutant.outcome);

    return outcomeText === null ? formatChange(mutant) : `${formatChange(mutant)}\n  ${outcomeText}`;
  });

  return lines.length === 0 ? [] : [{ kind: 'section', title: sectionTitles[state], body: [buildNote(...lines)] }];
};

const formatHeadline = (result: MutateResult, survivorCount: number): string =>
{
  if (survivorCount > 0)
  {
    return `${formatCount(survivorCount, 'change', 'changes')} survived`;
  }

  return result.mutants.every((mutant) => mutant.outcome === null) ? 'No change was tried' : 'No change survived';
};

const getSummaryState = (result: MutateResult, survivorCount: number): StatusState =>
{
  if (survivorCount > 0)
  {
    return result.failsOnSurvivors ? 'broken' : 'attention';
  }

  const isEachSettled = result.mutants.every((mutant) =>
  {
    return mutant.outcome !== null && mutant.outcome.state !== 'undecided';
  });

  return isEachSettled ? 'done' : 'attention';
};

const listSelectionLines = ({ kinds, shard }: MutationReport): RichText[] =>
{
  return [
    ...(kinds === undefined ? [] : [buildAside(`Selected kinds: ${kinds.join(', ')}`)]),
    ...(shard === undefined ? [] : [buildAside(`Shard ${shard.index} of ${shard.count}`)]),
  ];
};

const hasChangesElsewhere = ({ shard }: MutationReport): boolean => shard !== undefined && shard.totalCount > 0;

const formatEmptySelection = (report: MutationReport): string =>
{
  if (hasChangesElsewhere(report))
  {
    return 'No changes in this shard';
  }

  return report.kinds === undefined ? 'Nothing to change' : 'No changes of the selected kinds';
};

const buildSummaryBlock = (result: MutateResult): Block =>
{
  if (result.mutants.length === 0)
  {
    return buildStatus({
      state: 'attention',
      title: formatEmptySelection(result),
      lines: hasChangesElsewhere(result) || result.kinds !== undefined ? listSelectionLines(result) : [
        ...listSelectionLines(result),
        buildAside('No function of the selection has both a contract and a body that bell can change'),
      ],
    });
  }

  const survivorCount = listMutantsIn(result, 'survived').length;
  const parts = listBarParts(barLooks, (state) => listMutantsIn(result, state).length);

  return buildStatus({
    state: getSummaryState(result, survivorCount),
    title: formatHeadline(result, survivorCount),
    lines: listSelectionLines(result),
    body: [{ kind: 'bar', parts: parts, caption: null }],
  });
};

const listSurvivorBlocks = (result: MutateResult): Block[] =>
{
  const section = listMutantSection(result, 'survived');

  return section.length === 0
    ? []
    : [
      ...section,
      buildNote(buildAside(
        'A survivor shows a behavior the contract does not pin down, or a change that alters no behavior. It is no proof of a bug.',
      )),
    ];
};

const unmutatedTitles: Record<UnmutatedFunction['reason'], string> = {
  'no-contract': 'Not changed, for want of a contract',
  'no-body': 'Not changed, for want of a body in the source',
  'unreadable-body': 'Not changed, since bell cannot read the body',
  'no-mutant': 'Not changed, since the body holds nothing bell changes',
};

const listUnmutatedBlocks = (result: MutateResult | MutationList): Block[] =>
{
  // Object.keys answers the keys of the literal, whose type is the reason.
  const reasons = Object.keys(unmutatedTitles) as UnmutatedFunction['reason'][];

  return reasons.flatMap((reason): Block[] =>
  {
    const paths = result.unmutatedFunctions.filter((entry) => entry.reason === reason).map((entry) => entry.path);

    return paths.length === 0
      ? []
      : [{
        kind: 'section',
        title: unmutatedTitles[reason],
        body: [buildNote(buildAside(paths.map(toOneLine).join(', ')))],
      }];
  });
};

const formatStopText = (stoppedBy: NonNullable<MutateResult['stoppedBy']>): string =>
{
  switch (stoppedBy)
  {
    case 'max-mutants':
      return 'since `--max-mutants` let in no more. A higher count tries more';
    case 'timeout':
      return 'since the time of the run ended. A higher `--timeout` tries more, and so does a run on fewer functions';
    case 'interrupt':
      return 'since the run was interrupted';
  }
};

const listStopBlocks = (result: MutateResult): Block[] =>
{
  if (result.stoppedBy === null)
  {
    return [];
  }

  const countText = formatCount(listMutantsIn(result, 'untried').length, 'change was', 'changes were');

  return [buildNote(parseAsideProse(`${countText} not tried, ${formatStopText(result.stoppedBy)}`))];
};

const listDetailBlocks = (result: MutateResult, reader: OutputReader): Block[] =>
{
  return reader.isVerbose
    ? [
      ...listMutantSection(result, 'caught'),
      ...listMutantSection(result, 'not-compiled'),
    ]
    : [];
};

type MutationFinding = {
  ruleId: 'survived-mutation' | 'undecided-mutation' | 'mutation-timeout';
  level: WorkflowAnnotation['level'];
  title: string;
  message: string;
  place: ReportedMutant['place'] | null;
  properties?: { kind: MutationKind; };
};

const listMutationFindings = (result: MutateResult): MutationFinding[] =>
{
  const level = result.failsOnSurvivors ? 'error' : 'warning';
  const survivors: MutationFinding[] = [];
  const undecided: MutationFinding[] = [];

  for (const mutant of result.mutants)
  {
    const { outcome, place } = mutant;

    if (outcome?.state !== 'survived' && outcome?.state !== 'undecided')
    {
      continue;
    }

    const survived = outcome.state === 'survived';
    const title = survived ? 'Change survived' : 'Undecided change';
    const explanation = survived
      ? 'The proof accepted this change. Check whether it alters the behavior you want.'
      : formatSourceMessage(cutMessage(outcome.message));
    const findings = survived ? survivors : undecided;

    findings.push({
      ruleId: `${outcome.state}-mutation`,
      level: level,
      title: cutMessage(`${title} in ${toOneLine(mutant.functionPath)}`),
      message: cutMessage(`${formatEdit(mutant)}.\n${explanation}`),
      place: place,
      properties: { kind: mutant.kind },
    });
  }

  // Put survivors first in the limited space of a step. A time limit applies to the run as a whole.
  const findings = [...survivors, ...undecided];

  if (result.stoppedBy === 'timeout')
  {
    findings.push({
      ruleId: 'mutation-timeout',
      level: level,
      place: null,
      title: 'Mutation run timed out',
      message: 'Time ran out before all chosen changes were tried. Increase --timeout or select fewer functions.',
    });
  }

  return findings;
};

const listMutationAnnotations = (result: MutateResult | MutationList): WorkflowAnnotation[] =>
{
  if (result.listed === true)
  {
    return [];
  }

  return listMutationFindings(result).map(({ title, message, level, place }) =>
  {
    const annotation: WorkflowAnnotation = { level: level, title: title, message: message };

    if (place !== null)
    {
      annotation.place = { filePath: join(result.projectFolder, place.path), line: place.line, column: place.column };
    }

    return annotation;
  });
};

const formatProposal = (mutant: ListedMutant): string =>
{
  const original = formatSourceText(mutant.original);
  const replacement = formatSourceText(mutant.replacement);
  const change = replacement === '' ? `omit \`${original}\`` : `change \`${original}\` to \`${replacement}\``;

  return `${formatSourcePlace(mutant.place)} in ${toOneLine(mutant.functionPath)} (${mutant.kind}): ${change}`;
};

const listProposalBlocks = (list: MutationList): Block[] =>
{
  const count = list.mutants.length;
  const total = formatCount(list.availableCount, 'change', 'changes');
  const chosen = count < list.availableCount ? `${count} of ${total}` : total;

  return [
    buildStatus({
      state: count === 0 ? 'attention' : 'done',
      title: count === 0 ? formatEmptySelection(list) : `${chosen} to try`,
      lines: [...listSelectionLines(list), buildAside('No proof ran')],
    }),
    ...list.mutants.map((mutant) => buildNote(formatProposal(mutant))),
    ...listUnmutatedBlocks(list),
  ];
};

export const mutateCommand: Command<'mutate', MutateResult | MutationList> = {
  run: async (input, context) =>
  {
    if (input.options.list && input.options['fail-on-survivors'])
    {
      return refuseArguments('mutate', 'bell mutate --list takes no --fail-on-survivors. Listing runs no proof.');
    }

    const report = parseSarifPath('mutate', context.cwd, input.options);

    if (!report.success)
    {
      return report;
    }

    const filePath = report.value;

    if (input.options.list && filePath !== null)
    {
      return refuseArguments('mutate', 'bell mutate --list takes no --sarif. Listing runs no proof.');
    }

    const kinds = parseKinds(input.options.kind);

    if (!kinds.success)
    {
      return kinds;
    }

    const shard = parseShard(input.options.shard);

    if (!shard.success)
    {
      return shard;
    }

    const mutantMaxCount = parsePositiveIntegerOption({
      commandName: 'mutate',
      optionName: 'max-mutants',
      text: input.options['max-mutants'],
      maximum: MUTANT_COUNT_MAX,
    });

    if (!mutantMaxCount.success)
    {
      return mutantMaxCount;
    }

    const timeoutSeconds = parsePositiveIntegerOption({
      commandName: 'mutate',
      optionName: 'timeout',
      text: input.options.timeout,
      maximum: CHILD_PROCESS_TIMEOUT_MAX_SECONDS,
    });

    if (!timeoutSeconds.success)
    {
      return timeoutSeconds;
    }

    const selection = {
      context: context,
      selection: input.positionals,
      kinds: kinds.value,
      shard: shard.value,
      mutantMaxCount: mutantMaxCount.value,
      timeoutSeconds: timeoutSeconds.value ?? DEFAULT_MUTATE_TIMEOUT_SECONDS,
    };

    if (input.options.list)
    {
      return runProjectCommand({
        context: context,
        commandText: LIST_MUTATIONS_COMMAND_TEXT,
        workFolderName: 'mutate',
        open: (params) => openBuildRun({ ...params, target: PROVING_COMPILER_TARGET }),
        run: (opened, workFolderPath) =>
          listProjectMutations({ ...selection, opened: opened, workFolderPath: workFolderPath }),
      });
    }

    const run = await runProjectCommand({
      context: context,
      commandText: MUTATE_COMMAND_TEXT,
      workFolderName: 'mutate',
      open: openProofRun,
      run: (opened, workFolderPath) =>
      {
        return mutateProject({
          ...selection,
          opened: opened,
          workFolderPath: workFolderPath,
          failsOnSurvivors: input.options['fail-on-survivors'],
        });
      },
    });

    if (!run.success || filePath === null)
    {
      return run;
    }

    const result = run.value;
    const saved = await saveSarifReport({
      command: 'mutate',
      filePath: filePath,
      overwrite: input.options.overwrite,
      content: formatSarif({
        command: 'mutate',
        bellVersion: context.bellVersion,
        properties: {
          changes: result.mutants.length,
          untried: listMutantsIn(result, 'untried').length,
          ...(result.stoppedBy === null ? {} : { stoppedBy: result.stoppedBy }),
          exitStatus: getMutateExitStatus(result),
        },
        findings: listMutationFindings(result).map(({ title, message, ...finding }) => ({
          ...finding,
          message: `${title}\n${message}`,
        })),
      }),
    });

    return saved.success ? { success: true, value: { ...result, sarifFile: filePath } } : saved;
  },
  blocks: (result, reader) =>
  {
    if (result.listed === true)
    {
      return listProposalBlocks(result);
    }

    return [
      buildSummaryBlock(result),
      ...listSurvivorBlocks(result),
      ...listMutantSection(result, 'undecided'),
      ...listDetailBlocks(result, reader),
      ...listUnmutatedBlocks(result),
      ...listStopBlocks(result),
      ...(result.sarifFile === undefined
        ? []
        : [buildNote(`Wrote the SARIF report to ${toOneLine(result.sarifFile)}`)]),
    ];
  },
  annotations: listMutationAnnotations,
  exitStatus: (result) => result.listed === true ? 0 : getMutateExitStatus(result),
};
