import { describe, expect, it } from 'vitest';

import type { TestAnswer, TestResult } from '@rattlebell/contract/test-command';

import {
  internalCrateFolderNameSchema,
  packageNameSchema,
  programNameSchema,
  testFileNameSchema,
} from '@rattlebell/contract/names';

import { formatTestJUnit } from './test-junit.ts';

const app = packageNameSchema.parse('acme__app');

const report = (tests: TestAnswer[]): TestResult =>
{
  const count = (outcome: TestAnswer['outcome']) => tests.filter((test) => test.outcome === outcome).length;

  return {
    name: app,
    target: null,
    nameFilter: null,
    durationMs: 1205,
    tests: tests,
    counts: { passed: count('passed'), failed: count('failed'), leftOut: count('left-out') },
    proof: null,
  };
};

describe('formatTestJUnit', () =>
{
  it('distinguishes like names by target and gives the time and counts of the run', () =>
  {
    const result = report([
      { target: { kind: 'library' }, name: 'tests::runs', outcome: 'passed' },
      {
        target: { kind: 'internal-crate', name: internalCrateFolderNameSchema.parse('codec') },
        name: 'tests::runs',
        outcome: 'failed',
        failure: {
          crateName: app,
          message: 'assertion failed\nleft: 3\nright: 4',
          place: { path: 'crates/codec/src/lib.rt', line: 12, column: 7 },
          printedText: 'before the failure\n',
        },
      },
      { target: { kind: 'program', name: programNameSchema.parse('serve') }, name: 'smoke', outcome: 'passed' },
      {
        target: { kind: 'test-file', name: testFileNameSchema.parse('serve') },
        name: 'smoke',
        outcome: 'left-out',
        reason: null,
      },
      { target: { kind: 'documentation' }, name: 'src/lib.rt - (line 4)', outcome: 'left-out', reason: 'needs a < b' },
    ]);

    expect(formatTestJUnit(result)).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites tests="5" failures="1" errors="0" skipped="2" time="1.205">
  <testsuite name="@acme/app" tests="5" failures="1" errors="0" skipped="2" time="1.205">
    <testcase classname="acme__app.library" name="tests::runs"/>
    <testcase classname="acme__app.internal-crate.codec" name="tests::runs">
      <failure message="assertion failed">crates/codec/src/lib.rt:12:7: assertion failed
left: 3
right: 4</failure>
      <system-out>before the failure
</system-out>
    </testcase>
    <testcase classname="acme__app.program.serve" name="smoke"/>
    <testcase classname="acme__app.test-file.serve" name="smoke">
      <skipped/>
    </testcase>
    <testcase classname="acme__app.documentation" name="src/lib.rt - (line 4)">
      <skipped message="needs a &lt; b">needs a &lt; b</skipped>
    </testcase>
  </testsuite>
</testsuites>
`);
  });

  it('quotes text and attributes, keeping Unicode and replacing characters outside XML 1.0', () =>
  {
    const result = report([{
      target: { kind: 'documentation' },
      name: 'x" & <y>\n\t🦀',
      outcome: 'failed',
      failure: {
        crateName: packageNameSchema.parse('geometry'),
        message: 'a" < b & c\r\nnext\u0000\u001B\uFFFE\uFFFF\uD800\u007F',
        place: null,
        printedText: ']]>\r</system-out>\t🦀',
      },
    }]);
    const xml = formatTestJUnit(result);

    expect(xml).toContain('name="x&quot; &amp; &lt;y&gt;&#10;&#9;🦀"');
    expect(xml).toContain(
      '<failure message="a&quot; &lt; b &amp; c">geometry: a&quot; &lt; b &amp; c&#13;\nnext�����\u007F</failure>',
    );
    expect(xml).toContain('<system-out>]]&gt;&#13;&lt;/system-out&gt;\t🦀</system-out>');
  });

  it('keeps a failure with no place, no printed text and a long message', () =>
  {
    const message = 'one line\n' + 'x'.repeat(5000);
    const xml = formatTestJUnit(report([{
      target: { kind: 'library' },
      name: 'fails',
      outcome: 'failed',
      failure: { crateName: app, place: null, message: message, printedText: '' },
    }]));

    expect(xml).toContain(`<failure message="one line">${message}</failure>`);
    expect(xml).not.toContain('<system-out>');
  });

  it('records an empty run without inventing a failed test', () =>
  {
    const result = report([]);
    const xml = formatTestJUnit({ ...result, emptyRunFailed: true });
    expect(xml).toContain('tests="0" failures="0" errors="0" skipped="0"');
    expect(xml).toContain('<system-err>--fail-on-empty requires at least one test to run</system-err>');
    expect(xml).not.toContain('<testcase');
    expect(formatTestJUnit(result)).not.toContain('system-err');
  });
});
