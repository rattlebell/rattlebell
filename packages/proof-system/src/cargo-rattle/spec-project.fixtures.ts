import type { ProofProgram, ProofProject } from '../proof-system.ts';
import type { CheckRun } from './check-report.ts';
import type { ToolReport, ToolReportReader, ToolReportRun, ToolRunEnd } from './diagnostic-lines.ts';

import { programNameSchema } from '@rattlebell/contract/names';

import { noPackagePrograms } from '../package-programs.ts';
import { buildSpecCrate } from '../proof-crate.fixtures.ts';
import { buildCheckReportReader } from './check-report.ts';
import { buildToolProject } from './tool-project.ts';

// The library acme__top, which depends on acme__middle, which depends on acme__base.
export const specProject: ProofProject = {
  crates: [
    buildSpecCrate('acme__base'),
    buildSpecCrate('acme__middle', { dependencyNames: ['acme__base'] }),
    buildSpecCrate('acme__top', { dependencyNames: ['acme__middle'] }),
  ],
  programs: noPackagePrograms,
};

export const buildSpecProgram = (name: string): ProofProgram =>
{
  return { name: programNameSchema.parse(name), folderPath: `bins/${name}`, rootFilePath: 'src/main.rt' };
};

// The library of specProject with two programs, of which the name of the second is no name of a crate.
export const specProjectWithPrograms: ProofProject = {
  ...specProject,
  programs: { found: [buildSpecProgram('serve'), buildSpecProgram('2048')], faults: [] },
};

// The program acme__app, which depends on acme__top and the libraries below it.
export const specProgramProject: ProofProject = {
  crates: [
    ...specProject.crates,
    buildSpecCrate('acme__app', { kind: 'program', rootFilePath: 'src/main.rt', dependencyNames: ['acme__top'] }),
  ],
  programs: noPackagePrograms,
};

// A line of the tool as it writes it, or the fields of its JSON.
export type SpecLine = string | Record<string, unknown>;

// An error of the sources of acme__base, which its file names alone.
export const specErrorLine = {
  reason: 'error',
  severity: 'error',
  crate: null,
  message: 'nothing named `missing` is in scope',
  file: 'acme__base/src/lib.rt',
  line: 2,
  column: 1,
  rendered: '',
};

// The errors by which the compiler names a bug of its own, in each wording.
export const compilerBugMessages = [
  'compiler bug: name resolution failed a check of its own; please report it',
  'internal error: the typed form of this item is ill formed',
  'no proof can be generated yet for internal error: a type lacks some of its parts',
  'the MIR of `acme__base` fails its type check with `--max-type-depth 128`',
  'internal: an item of the crate mentions something that is missing; please report it',
  "internal: the interface of `acme__base` doesn't read back as it was written",
];

// The errors by which the compiler names a call of the operating system that failed.
export const machineFaultMessages = [
  "can't write out/x.rto: No space left on device (os error 28)",
  "can't move out/app: Permission denied (os error 13)",
  "can't start a thread",
  "can't read acme__base/src/lib.rt: Too many open files (os error 24)",
];

export const readSpecLines = <TFindings, TEnd>(
  reader: ToolReportReader<TFindings, TEnd>,
  lines: SpecLine[],
): ToolReport<TFindings, TEnd> =>
{
  return lines.reduce<ToolReport<TFindings, TEnd>>((report, line) =>
  {
    return reader.takeLine(report, typeof line === 'string' ? line : JSON.stringify({ version: 1, ...line }));
  }, reader.emptyReport);
};

export const buildSpecToolRun = <TFindings, TEnd extends { exit_status: number; }>(params: {
  reader: ToolReportReader<TFindings, TEnd>;
  lines: SpecLine[];
  // null for an exit with the code the last line names.
  end: ToolRunEnd | null;
}): ToolReportRun<TFindings, TEnd> =>
{
  const report = readSpecLines(params.reader, params.lines);

  return { end: params.end ?? { kind: 'exited', exitCode: report.end?.exit_status ?? 0 }, report: report };
};

export const checkRefusedLine = { reason: 'check-finished', verdict: 'refused', exit_status: 101 };

export const buildSpecCheck = (lines: SpecLine[], end: ToolRunEnd | null = null): CheckRun =>
{
  return buildSpecToolRun({
    reader: buildCheckReportReader(buildToolProject(specProject)),
    lines: lines,
    end: end,
  });
};
