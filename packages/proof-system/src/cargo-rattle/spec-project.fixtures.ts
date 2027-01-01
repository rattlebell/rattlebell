import type { BuiltCrate, ProofProject } from '../proof-system.ts';
import type { CheckRun } from './check-report.ts';
import type { ToolReport, ToolReportReader, ToolReportRun, ToolRunEnd } from './diagnostic-lines.ts';
import type { ProveEnd } from './prove-report.ts';

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { buildPackedArtifactFileName } from '@rattlebell/contract/artifact-entry';
import { crateNameSchema } from '@rattlebell/contract/names';
import { versionSchema } from '@rattlebell/contract/versions';

import { noPackagePrograms } from '../package/programs.ts';
import { buildSpecCrate, buildSpecInternalCrate, buildSpecProgram } from '../proof-crate.fixtures.ts';
import { listBuiltFileNames } from './built-crates.ts';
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

// The library acme__top, which depends on acme__base, each with internal crates. The main crate of acme__base reaches
// table alone. That of acme__top reaches codec, its two programs share frame above it, and nothing reaches spare.
export const specProjectWithInternalCrates: ProofProject = {
  crates: [
    buildSpecCrate('acme__base', {
      usedCrateNames: ['acme__base___table'],
      internalCrates: {
        found: [buildSpecInternalCrate('acme__base___extra'), buildSpecInternalCrate('acme__base___table')],
        faults: [],
      },
    }),
    buildSpecCrate('acme__top', {
      dependencyNames: ['acme__base'],
      usedCrateNames: ['acme__top___codec'],
      internalCrates: {
        found: [
          buildSpecInternalCrate('acme__top___codec'),
          buildSpecInternalCrate('acme__top___frame', ['acme__top___codec']),
          buildSpecInternalCrate('acme__top___spare'),
        ],
        faults: [],
      },
    }),
  ],
  programs: {
    found: [buildSpecProgram('serve', ['acme__top___frame']), buildSpecProgram('2048', ['acme__top___frame'])],
    faults: [],
  },
};

// The program acme__app, whose main crate reaches its internal crate codec, and nothing its internal crate spare.
export const specProgramProjectWithInternalCrates: ProofProject = {
  crates: [
    buildSpecCrate('acme__app', {
      kind: 'program',
      rootFilePath: 'src/main.rt',
      usedCrateNames: ['acme__app___codec'],
      internalCrates: {
        found: [buildSpecInternalCrate('acme__app___codec'), buildSpecInternalCrate('acme__app___spare')],
        faults: [],
      },
    }),
  ],
  programs: noPackagePrograms,
};

export const getSpecBuiltFileText = (fileName: string): string =>
{
  return `the content of ${fileName}`;
};

// With the integrity of each file a proof takes, whose folder stands nowhere. Its package assumes no function.
export const buildSpecBuiltCrate = (name: string, versionText = '1.0.0'): BuiltCrate =>
{
  const crateName = crateNameSchema.parse(name);
  const files = listBuiltFileNames(crateName).map((fileName) =>
  {
    const bytes = Buffer.from(getSpecBuiltFileText(fileName));

    return [fileName, { integrity: computeIntegrity(bytes), sizeBytes: bytes.length }] as const;
  });

  return {
    name: crateName,
    version: versionSchema.parse(versionText),
    folderPath: `/built/${name}`,
    files: Object.fromEntries(files),
    assumed: { functionNames: [], isComplete: true },
  };
};

// The same crate with its packed files in a new folder.
export const createSpecBuiltCrate = async (name: string, versionText?: string): Promise<BuiltCrate> =>
{
  const builtCrate = buildSpecBuiltCrate(name, versionText);
  const folderPath = await createTemporaryFolder();

  for (const fileName of Object.keys(builtCrate.files))
  {
    const packedFilePath = join(folderPath, buildPackedArtifactFileName(fileName));

    await writeFile(packedFilePath, zstdCompressSync(getSpecBuiltFileText(fileName)));
  }

  return { ...builtCrate, folderPath: folderPath };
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
  "this couldn't be checked, which is a bug in the compiler: it broke its rule `Moves`",
];

// The words of a compiler whose disk ran full while it wrote the proof of acme__base.
export const fullDiskMessage =
  "no part of module Rattle-acme__base-crate-gathered.piece'121638 can be written: no checked file could be written for module Rattle-acme__base-crate-needs.piece'173: /work/prove/crates/acme__base/acme__base.theorem.cache: No space left on device (os error 28)";

// The errors by which the compiler names a call of the operating system that failed.
export const machineFaultMessages = [
  "can't write out/x.rto: No space left on device (os error 28)",
  "can't move out/app: Permission denied (os error 13)",
  "can't start a thread",
  "can't read acme__base/src/lib.rt: Too many open files (os error 24)",
  fullDiskMessage,
  'no parts were written: no checked file could be written for module Rattle-acme__base-crate-code: /work/acme__base.contracts.cache: Disk quota exceeded (os error 122)',
  'no part of module Rattle-acme__base-crate-code can be written: /work/acme__base.theorem.cache/carried: Input/output error (os error 5)',
  '/work/acme__base.theorem.cache/carried: No space left on device (os error 28)',
  "module Rattle-acme__base-crate-code has no checked file in this check's own directory: Input/output error (os error 5)",
  'no parts were written: /work/acme__base.theorem.cache/carried (Too many open files (os error 24)) could not be read',
  'a part of module Rattle-acme__base-crate-code (Input/output error (os error 5)) could not be read',
  'a part of module Rattle-acme__base-crate-code (Input/output error (os error 5)) could not be read. The parts that this check wrote cannot be moved away either (Read-only file system (os error 30)), and a check above would read them: remove /work/acme__top.theorem.cache/carried',
  "cannot move away the parts that an earlier check left in /work/acme__base.theorem.cache/carried: Permission denied (os error 13). A check above would read them beside this check's new files. Give this check an empty cache directory, or remove that folder",
  "the check has to start over, but can't remove /work/acme__base.theorem.cache/Rattle-acme__base-crate-code.oantt, which it has just written (Read-only file system (os error 30)). Remove it, or run without the cache",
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

export const specProvedEnd: ProveEnd = {
  reason: 'prove-finished',
  verdict: 'proved',
  exit_status: 0,
  goals: 0,
  errors: 0,
  errors_found: null,
  errors_listed: null,
  message: null,
  assumed: [],
  assumed_may_lack: false,
  alone: [],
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
