import type { ToolRunEndFinished } from './diagnostic-lines.ts';

import { testFileNameSchema } from '@rattlebell/contract/names';
import { describe, expect, it } from 'vitest';

import { specProjectWithPrograms } from './spec-project.fixtures.ts';
import { readTestList } from './test-list.ts';
import { listToolTestTargets } from './test-report.ts';
import { buildTestToolProject } from './tool-project.ts';

const toolProject = buildTestToolProject(specProjectWithPrograms, {
  found: [testFileNameSchema.parse('volume'), testFileNameSchema.parse('Upper-Case')],
  faults: [],
});
const passedEnd: ToolRunEndFinished = { kind: 'exited', exitCode: 0 };
const library = listToolTestTargets(toolProject, { kind: 'library' });

describe('readTestList', () =>
{
  it('pairs each group with its target in compiler order, including empty groups and generated crate names', () =>
  {
    const targets = listToolTestTargets(toolProject, null);

    expect(readTestList({
      end: passedEnd,
      targets: targets,
      outputLines: [
        'tests::same: test',
        '',
        '1 test, 0 benchmarks',
        'first: test',
        'second: test',
        '',
        '2 tests, 0 benchmarks',
        '',
        '0 tests, 0 benchmarks',
        'tests::same: test',
        '',
        '1 test, 0 benchmarks',
        'last: test',
        '',
        '1 test, 0 benchmarks',
      ],
    })).toEqual({
      success: true,
      value: [
        { target: { kind: 'library' }, name: 'tests::same' },
        { target: { kind: 'program', name: '2048' }, name: 'first' },
        { target: { kind: 'program', name: '2048' }, name: 'second' },
        { target: { kind: 'test-file', name: 'Upper-Case' }, name: 'tests::same' },
        { target: { kind: 'test-file', name: 'volume' }, name: 'last' },
      ],
    });
  });

  it('keeps the path, the item and the line of an example', () =>
  {
    const name = 'src/lib.rt - sizes::volume (line 4)';

    expect(readTestList({
      end: passedEnd,
      targets: 'documentation',
      outputLines: [`${name}: test`, '', '1 test, 0 benchmarks'],
    })).toEqual({ success: true, value: [{ name: name, target: { kind: 'documentation' } }] });
  });

  it('distinguishes no matches from a build that ended before it could list any tests', () =>
  {
    const input = { outputLines: ['', '0 tests, 0 benchmarks'], targets: library };
    expect(readTestList({ ...input, end: passedEnd })).toEqual({ success: true, value: [] });
    expect(readTestList({ ...input, end: { kind: 'exited', exitCode: 101 } })).toEqual({ success: true, value: null });
  });

  it.each([
    { title: 'no group', lines: [] },
    { title: 'no count', lines: ['loud: test'] },
    { title: 'an empty name', lines: [': test', '1 test, 0 benchmarks'] },
    { title: 'a different count', lines: ['loud: test', '2 tests, 0 benchmarks'] },
    { title: 'another entry', lines: ['0 tests, 0 benchmarks', 'extra: test'] },
    { title: 'a benchmark', lines: ['loud: benchmark', '0 tests, 1 benchmark'] },
    { title: 'another group', lines: ['0 tests, 0 benchmarks', '0 tests, 0 benchmarks'] },
    { title: 'an execution report', lines: ['running 1 test', 'test loud ... ok'] },
  ])('refuses $title', ({ lines }) =>
  {
    const report = readTestList({ end: passedEnd, targets: library, outputLines: lines });
    expect(report.success ? null : report.error).toContain('the output of cargo-rattle cannot be read');
  });
});
