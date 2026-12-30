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
import { buildNote, buildStatus } from '../output/blocks.ts';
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

const listAnnotations = (result: StrengthResult): WorkflowAnnotation[] =>
{
  return result.functions.flatMap((entry): WorkflowAnnotation[] =>
  {
    if (entry.verdict === 'fixed' || (entry.verdict === 'loose' && entry.markedLoose !== null))
    {
      return [];
    }

    const { path, line, column } = entry.place;

    return [{
      level: result.failOnLoose === true ? 'error' : 'warning',
      title: `${verdicts[entry.verdict]} contract of ${toOneLine(entry.name)}`,
      message: listDetails(entry).join('\n'),
      place: { filePath: join(result.projectFolder, path), line: line, column: column },
    }];
  });
};

export const strengthCommand: Command<'strength', StrengthResult> = {
  run: async (input, context) =>
  {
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

        return {
          success: true,
          value: {
            projectName: opened.project.manifest.name,
            projectFolder: opened.project.folderPath,
            functions: functions,
            ...(input.options['fail-on-loose'] ? { failOnLoose: true } : {}),
          },
        };
      },
    });
  },
  blocks: (result) =>
  {
    if (result.functions.length === 0)
    {
      const name = formatPackageDisplayName(result.projectName);

      return [buildStatus({ state: 'attention', title: `No public function to check in ${name}` })];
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
    ];
  },
  exitStatus: getStrengthExitStatus,
  annotations: listAnnotations,
};
