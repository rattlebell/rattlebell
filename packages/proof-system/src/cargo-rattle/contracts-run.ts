import type { SourcePlace } from '@rattlebell/contract/checks';
import type { Result } from '@rattlebell/contract/errors';

import type { ProjectRunUnanswered } from '../proof-system.ts';
import type { ToolReportRun, ToolSourceError } from './diagnostic-lines.ts';

import { compareCodeUnits } from '@rattlebell/contract/code-unit-order';

import { readSourcesRejected } from './build-answer.ts';
import { readReportEnd } from './diagnostic-lines.ts';

// What the readers of `cargo-rattle contracts` share, whichever of its lines they keep.

const LIST_CUT_OFF_TEXT = 'the list of contracts was cut off';

type ContractsRunWhole<TFindings> = {
  kind: 'whole';
  findings: TFindings;
};

// Fails with the fault of the machine or of the tool.
export const readContractsRun = <
  TFindings extends { errors: ToolSourceError[]; },
  TEnd extends { exit_status: number; message: string | null; },
>(
  run: ToolReportRun<TFindings, TEnd>,
  // Whether the findings hold as many lines as the last one counts.
  isWholeList: (findings: TFindings, end: TEnd) => boolean,
): Result<ContractsRunWhole<TFindings> | ProjectRunUnanswered, string> =>
{
  if (run.end.kind === 'timed-out')
  {
    return { success: true, value: run.end };
  }

  const findings = run.report.findings;
  const endLine = readReportEnd(run.end, run.report);

  if (!endLine.success)
  {
    return endLine;
  }

  if (endLine.value === null)
  {
    return { success: false, error: LIST_CUT_OFF_TEXT };
  }

  const rejected = readSourcesRejected(findings.errors);

  if (!rejected.success)
  {
    return rejected;
  }

  if (rejected.value !== null)
  {
    return { success: true, value: rejected.value };
  }

  if (!isWholeList(findings, endLine.value))
  {
    return { success: false, error: LIST_CUT_OFF_TEXT };
  }

  if (endLine.value.exit_status !== 0)
  {
    return {
      success: false,
      error: endLine.value.message ?? `cargo-rattle exited with the code ${endLine.value.exit_status}`,
    };
  }

  return { success: true, value: { kind: 'whole', findings: findings } };
};

type SourceDeclaration = {
  path: string;
  place: SourcePlace;
};

// The tool lists the declarations of a file in an order of its own.
export const sortBySource = <TEntry>(
  entries: TEntry[],
  getDeclaration: (entry: TEntry) => SourceDeclaration,
): TEntry[] =>
{
  const filePaths = [...new Set(entries.map((entry) => getDeclaration(entry).place.path))];
  const filePositions = new Map(filePaths.map((filePath, position) => [filePath, position]));
  const getFilePosition = (declaration: SourceDeclaration): number =>
  {
    return filePositions.get(declaration.place.path) ?? 0;
  };

  return entries.toSorted((leftEntry, rightEntry) =>
  {
    const left = getDeclaration(leftEntry);
    const right = getDeclaration(rightEntry);

    return getFilePosition(left) - getFilePosition(right)
      || left.place.line - right.place.line
      || left.place.column - right.place.column
      // Those one macro wrote share its place.
      || compareCodeUnits(left.path, right.path);
  });
};
