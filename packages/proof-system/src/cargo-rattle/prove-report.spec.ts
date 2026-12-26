import type { ProveReport } from './prove-report.ts';

import { packageNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { buildProveReportReader, lacksIncludedFile } from './prove-report.ts';
import { readSpecLines, specProject } from './spec-project.fixtures.ts';
import { buildToolProject } from './tool-project.ts';

const baseName = packageNameSchema.parse('acme__base');
const topName = packageNameSchema.parse('acme__top');

const goalLine = {
  reason: 'goal',
  crate: 'acme__base',
  declaration: 'volume',
  name: 'returns',
  message: '⟦result ≡ 2⟧ where result = 1',
  file: 'acme__base/src/lib.rt',
  line: 4,
  column: 5,
};

const errorLine = {
  reason: 'error',
  severity: 'error',
  crate: 'acme__base',
  message: 'nothing named `missing` is in scope',
  file: 'acme__base/src/lib.rt',
  line: 2,
  column: 1,
  rendered: '',
};

const finishedLine = {
  reason: 'prove-finished',
  verdict: 'proved',
  exit_status: 0,
  goals: 0,
  errors: 0,
  message: null,
};

const readSpecReport = (lines: (string | Record<string, unknown>)[]): ProveReport =>
{
  return readSpecLines(buildProveReportReader(buildToolProject(specProject)), lines);
};

describe('buildProveReportReader', () =>
{
  it('skips a line whose reason it does not know, and keys it does not know', () =>
  {
    const report = readSpecReport([{ reason: 'timing', seconds: 3 }, { ...finishedLine, seconds: 3 }]);

    expect(report).toMatchObject({ unreadableCause: null, end: { verdict: 'proved', exitStatus: 0 } });
  });

  it.each([
    { title: 'a text that is no JSON', line: 'Traceback (most recent call last):' },
    { title: 'JSON that is no object with a reason', line: '[]' },
    { title: 'a version of the form it does not know', line: { ...finishedLine, version: 2 } },
    { title: 'a known reason in a form it does not know', line: { ...goalLine, declaration: null } },
    { title: 'a goal of a crate the project does not hold', line: { ...goalLine, crate: 'std' } },
    { title: 'a goal outside the sources of its crate', line: { ...goalLine, file: 'acme__top/src/lib.rt' } },
    { title: 'an error of a crate the project does not hold', line: { ...errorLine, crate: 'std' } },
  ])('finds the output unreadable for $title, whatever follows', (testCase) =>
  {
    const report = readSpecReport([testCase.line, finishedLine]);

    expect(report.unreadableCause).not.toBeNull();
    expect(report.end).toBeNull();
  });

  it('finds the output unreadable for a line that follows the last one', () =>
  {
    expect(readSpecReport([finishedLine, goalLine]).unreadableCause).toBe('a line of it follows the one that ends it');
  });

  it('keeps the first goals of a crate up to the bound of the contract, and counts each', () =>
  {
    const report = readSpecReport(Array.from({ length: 101 }, (_, i) => ({ ...goalLine, line: i + 1 })));
    const findings = report.findings.crates.get(baseName);

    expect(findings?.goals).toHaveLength(100);
    expect(findings?.goals.at(-1)?.place.line).toBe(100);
    expect(findings?.goalCount).toBe(101);
    expect(report.findings.goalLineCount).toBe(101);
  });

  it('counts a warning and holds it against no crate', () =>
  {
    const report = readSpecReport([{ ...errorLine, severity: 'warning' }]);

    expect(report.findings).toEqual({ crates: new Map(), goalLineCount: 0, errorLineCount: 1 });
  });

  it('keeps the first rejection of a crate, and a fault the compiler calls its own apart from it', () =>
  {
    const report = readSpecReport([
      { ...errorLine, message: 'compiler bug: no such block' },
      errorLine,
      { ...errorLine, message: 'a later error' },
    ]);

    expect(report.findings.crates.get(baseName)).toMatchObject({
      compilerFault: 'compiler bug: no such block',
      rejection: {
        message: 'nothing named `missing` is in scope',
        place: { path: 'src/lib.rt', line: 2, column: 1 },
      },
    });
  });

  it('keeps an included file the proof cannot read apart from a rejection', () =>
  {
    const report = readSpecReport([{
      ...errorLine,
      message:
        "`include_str!` needs a UTF-8 file, and `include_bytes!` any file, inside the folder of the crate's root; neither can get its path from a macro",
    }]);

    expect(report.findings.crates.get(baseName)).toMatchObject({ lacksIncludedFile: true, rejection: null });
    expect(lacksIncludedFile(report)).toBe(true);
    expect(lacksIncludedFile(readSpecReport([errorLine]))).toBe(false);
  });

  it('holds an error of the program above a library against the library', () =>
  {
    const report = readSpecReport([{ ...errorLine, crate: 'proof_root', file: null, line: null, column: null }]);

    expect(report.findings.crates.get(topName)?.rejection).toEqual({
      message: 'nothing named `missing` is in scope',
      place: null,
    });
  });

  it.each([
    {
      title: 'the crate that calls it, where the compiler names one',
      functionName: 'acme__base::getpid',
      rendered: "error: …\n    `acme__top` uses it, and isn't sliced, so all of it counts\n",
      crateName: topName,
    },
    {
      title: 'the crate that declares it, where the compiler names no caller',
      functionName: 'acme__base::getpid',
      rendered: 'error: …\n',
      crateName: baseName,
    },
    {
      title: 'the root, where neither is a crate of the project',
      functionName: 'std::getpid',
      rendered: "error: …\n    `core` uses it, and isn't sliced, so all of it counts\n",
      crateName: topName,
    },
  ])('holds a foreign function against $title', (testCase) =>
  {
    const report = readSpecReport([{
      ...errorLine,
      crate: 'proof_root',
      message:
        `the program needs \`${testCase.functionName}\`, which is foreign or which its crate's theorem leaves out`,
      rendered: testCase.rendered,
    }]);

    expect([...report.findings.crates]).toEqual([
      [testCase.crateName, expect.objectContaining({ foreignFunctionNames: [testCase.functionName], rejection: null })],
    ]);
  });
});
