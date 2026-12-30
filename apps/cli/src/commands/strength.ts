import type { FunctionStrength, StrengthResult } from '@rattlebell/contract/strength-command';
import type { WorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

import type { Command } from '../command.ts';
import type { Block } from '../output/blocks.ts';

import { join } from 'node:path';

import { CHILD_PROCESS_TIMEOUT_MAX_SECONDS } from '@rattlebell/child-process/child-process';
import { quoteForeignText, toOneLine } from '@rattlebell/contract/foreign-text';
import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { getStrengthExitStatus } from '@rattlebell/contract/strength-command';
import { getRootCrate } from '@rattlebell/proof-system/proof-project';

import { prepareProofsRoots } from '../lib/default-tactic.ts';
import { formatCount } from '../lib/format-count.ts';
import { parsePositiveIntegerOption } from '../lib/positive-integer-option.ts';
import { parseSarifPath, saveSarifReport } from '../lib/sarif-report.ts';
import { buildNote, buildStatus } from '../output/blocks.ts';
import { formatSarif } from '../output/sarif.ts';
import { formatSourceMessage } from '../resolve/answer-text.ts';
import { buildProjectSourcesTexts, buildUnansweredRunError } from '../toolchain/project-build.ts';
import { openStrengthRun, runProjectCommand } from '../toolchain/project-run.ts';

const commandText = 'bell strength';

const describes = (entry: FunctionStrength, name: string): boolean =>
{
  return entry.name === name || entry.name.split('::').at(-1) === name;
};

const verdicts = { fixed: 'Fixed', loose: 'Loose', open: 'Open' };

const listDetails = (entry: FunctionStrength): string[] =>
{
  switch (entry.verdict)
  {
    case 'fixed':
      return [];
    case 'open':
      return [formatSourceMessage(entry.reason)];
    case 'loose':
    {
      const { inputs, first, second } = entry.witness;

      return [
        `With ${inputs === '' ? 'no inputs' : toOneLine(inputs)} the contract allows both outcomes`,
        `  ${toOneLine(first)}`,
        `  ${toOneLine(second)}`,
      ];
    }
  }
};

const buildFunctionBlock = (entry: FunctionStrength): Block =>
{
  const { name, place, verdict, total, markedLoose } = entry;
  const lines = listDetails(entry);

  if (markedLoose !== null)
  {
    lines.push(`Intentional choice — ${toOneLine(markedLoose)}`);
  }

  return buildStatus({
    state: verdict === 'fixed' ? 'done' : 'attention',
    title: `${verdicts[verdict]}  ${toOneLine(name)}  ${toOneLine(place.path)}:${place.line}${total ? '  total' : ''}`,
    lines: lines,
  });
};

type ContractFinding = {
  ruleId: 'loose-contract' | 'open-contract';
  title: string;
  level: WorkflowAnnotation['level'];
  message: string;
  place: FunctionStrength['place'];
};

// Annotations and SARIF flag the same questions and show the same witnesses.
const listFindings = (result: StrengthResult): ContractFinding[] =>
{
  return result.functions.flatMap((entry): ContractFinding[] =>
  {
    if (entry.verdict === 'fixed' || (entry.verdict === 'loose' && entry.markedLoose !== null))
    {
      return [];
    }

    return [{
      ruleId: `${entry.verdict}-contract`,
      level: result.failOnLoose === true ? 'error' : 'warning',
      title: `${verdicts[entry.verdict]} contract of ${toOneLine(entry.name)}`,
      message: listDetails(entry).join('\n'),
      place: entry.place,
    }];
  });
};

export const strengthCommand: Command<'strength', StrengthResult> = {
  run: async (input, context) =>
  {
    const report = parseSarifPath('strength', context.cwd, input.options);

    if (!report.success)
    {
      return report;
    }

    const timeout = parsePositiveIntegerOption({
      commandName: 'strength',
      optionName: 'timeout',
      text: input.options.timeout,
      maximum: CHILD_PROCESS_TIMEOUT_MAX_SECONDS,
    });

    if (!timeout.success)
    {
      return timeout;
    }

    return runProjectCommand({
      context: context,
      commandText: commandText,
      workFolderName: 'strength',
      open: openStrengthRun,
      run: async (opened, workFolderPath) =>
      {
        if (input.options['default-tactic'])
        {
          const prepared = await prepareProofsRoots({
            rootCrate: getRootCrate(opened.run.project),
            isDefaultTacticWanted: true,
            report: context.report,
          });

          if (!prepared.success)
          {
            return prepared;
          }
        }

        context.report({ kind: 'activity', label: 'Checking what the contracts allow', progress: null });

        const names = [...new Set(input.positionals)];
        const outcome = await opened.proofSystem.measureStrength({
          ...opened.run,
          workFolderPath: workFolderPath,
          timeoutSeconds: timeout.value,
          names: names,
        });

        if (!outcome.success)
        {
          return outcome;
        }

        if (outcome.value.kind === 'timed-out')
        {
          const time = formatCount(outcome.value.timeoutSeconds, 'second', 'seconds');

          return {
            success: false,
            error: {
              code: 'build-failed',
              message: `The compiler did not finish checking contract strength within ${time}.`,
              fix: 'Increase `--timeout` or name fewer functions and run `bell strength` again.',
            },
          };
        }

        if (outcome.value.kind === 'sources-rejected')
        {
          return {
            success: false,
            error: buildUnansweredRunError(outcome.value, {
              ...buildProjectSourcesTexts(commandText),
              localProject: opened.project,
              project: opened.run.project,
            }),
          };
        }

        const { functions } = outcome.value;
        const missing = names.find((name) => !functions.some((entry) => describes(entry, name)));

        if (missing !== undefined)
        {
          return {
            success: false,
            error: {
              code: 'function-not-found',
              message: `The compiler found no public function named ${quoteForeignText(missing)} to check.`,
              fix:
                'Run `bell strength` without a name to see every function it can check. Use `Type::method` for a method.',
            },
          };
        }

        const result: StrengthResult = {
          projectName: opened.project.manifest.name,
          projectFolder: opened.project.folderPath,
          functions: functions,
          ...(input.options['fail-on-loose'] ? { failOnLoose: true } : {}),
        };

        const filePath = report.value;
        if (filePath === null)
        {
          return { success: true, value: result };
        }

        const saved = await saveSarifReport({
          command: 'strength',
          filePath: filePath,
          overwrite: input.options.overwrite,
          content: formatSarif({
            command: 'strength',
            bellVersion: context.bellVersion,
            properties: { functions: functions.length, exitStatus: getStrengthExitStatus(result) },
            findings: listFindings(result).map(({ title, message, ruleId, place, level }) => ({
              ruleId: ruleId,
              level: level,
              message: `${title}\n${message}`,
              place: place,
            })),
          }),
        });

        return saved.success ? { success: true, value: { ...result, sarifFile: filePath } } : saved;
      },
    });
  },
  blocks: (result) =>
  {
    const report = result.sarifFile === undefined
      ? []
      : [buildNote(`Wrote the SARIF report to ${toOneLine(result.sarifFile)}`)];

    if (result.functions.length === 0)
    {
      const name = formatPackageDisplayName(result.projectName);

      return [buildStatus({ state: 'attention', title: `No public function to check in ${name}` }), ...report];
    }

    const fixed = result.functions.filter((entry) => entry.verdict === 'fixed').length;
    const loose = result.functions.filter((entry) => entry.verdict === 'loose');
    const marked = loose.filter((entry) => entry.markedLoose !== null).length;
    const open = result.functions.length - fixed - loose.length;

    return [
      ...result.functions.map(buildFunctionBlock),
      buildNote(
        `${fixed} fixed, ${loose.length} loose (${marked} intentional), ${open} open`,
        'Fixed means each input allows at most one outcome. Without a total mark a function can still panic or run forever.',
        'Run `bell check` to verify that the code keeps its contracts.',
      ),
      ...report,
    ];
  },
  exitStatus: getStrengthExitStatus,
  annotations: (result) =>
  {
    return listFindings(result).map(({ title, message, place, level }) => ({
      title: title,
      message: message,
      level: level,
      place: { filePath: join(result.projectFolder, place.path), line: place.line, column: place.column },
    }));
  },
};
