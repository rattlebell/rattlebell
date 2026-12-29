import { packageNameSchema } from '@rattlebell/contract/names';
import { rangeSchema, versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { ImportReport } from '../manifest-import/import-draft.ts';

import { drawSpecResult } from '../testing/drawn-output.ts';
import { listImportBlocks } from './import-report.ts';

const emptyReport: ImportReport = {
  tool: 'cargo-rattle',
  readFiles: ['Rattle.json'],
  unreadManifests: [],
  dependencies: [],
  undecidedDependencies: [],
  libraryCrates: [],
  otherCrates: [],
  decisions: [],
  withoutCounterpart: [],
  unreadParts: [],
  lookupError: null,
};

const drawSpecReport = (report: ImportReport): { person: string; plain: string; } =>
{
  return drawSpecResult({ blocks: listImportBlocks }, report);
};

describe('listImportBlocks', () =>
{
  it('leaves out each empty part', () =>
  {
    expect(drawSpecReport(emptyReport)).toEqual({
      person: `
  ✓ Read Rattle.json of cargo-rattle
`,
      plain: `Read Rattle.json of cargo-rattle
`,
    });
  });

  it('says what was read and taken, then what is left for the user', () =>
  {
    const acmeBits = packageNameSchema.parse('acme__bits');
    const range = rangeSchema.parse('^1.0.0');

    expect(drawSpecReport({
      tool: 'rattlery',
      readFiles: ['rattlery.json', 'BUILD.bazel'],
      unreadManifests: ['Rattle.json'],
      dependencies: [
        { kind: 'registry', crateName: 'bits', name: acmeBits, range: range },
        { kind: 'path', crateName: 'text', name: packageNameSchema.parse('text'), path: '../text', range: null },
      ],
      undecidedDependencies: [{
        crateName: 'paths',
        requirement: '1.0',
        origin: 'x.test/\npaths',
        reason: 'no-owner-named',
        candidates: [{
          name: packageNameSchema.parse('acme__paths'),
          latestVersion: versionSchema.parse('1.1.0'),
          addCall: 'bell add @acme/paths',
        }],
      }],
      libraryCrates: ['std', 'co\nre'],
      otherCrates: [{ crateName: 'util', path: 'crates/util' }, { crateName: 'cli', path: '' }],
      decisions: [{ key: 'dependencies', text: 'Run `bell init --from` in "../text"' }],
      withoutCounterpart: [{ file: 'BUILD.bazel', key: 'rattle_test', value: '{"name":"t"}' }],
      unreadParts: [
        { file: 'BUILD.bazel', line: 7, key: 'deps' },
        { file: 'BUILD.bazel', line: 9, key: null },
      ],
      lookupError: { code: 'registry-unreachable', message: 'No answer.', fix: 'Try again.' },
    })).toEqual({
      person: `
  ✓ Read rattlery.json, BUILD.bazel of Rattlery
    Not read: Rattle.json
  ✓ Took 2 dependencies
    @acme/bits ^1.0.0
    text at ../text
    Part of the toolchain: std, co re

  ▲ To decide in rattlebell.json: 1 point
    dependencies: Run b init --from in "../text"

  ▲ Left out until you decide: 1 dependency
    paths 1.0 from x.test/ paths: the files name no owner on GitHub, and a name alone proves no
    package
    If it is @acme/paths 1.1.0, run b add @acme/paths

  ▲ Not imported: 2 further crates, each a package of its own
    util in crates/util
    cli in .

  ▲ Without a counterpart in rattlebell.json
    BUILD.bazel: rattle_test = {"name":"t"}

  ▲ Not read, since only the other tool evaluates it
    BUILD.bazel:7 deps
    BUILD.bazel:9

  ▲ The registry did not answer every request
    No answer.
`,
      plain: `Read rattlery.json, BUILD.bazel of Rattlery
  Not read: Rattle.json
Took 2 dependencies
  @acme/bits ^1.0.0
  text at ../text
  Part of the toolchain: std, co re
warning  To decide in rattlebell.json: 1 point
  dependencies: Run \`bell init --from\` in "../text"
warning  Left out until you decide: 1 dependency
  paths 1.0 from x.test/ paths: the files name no owner on GitHub, and a name alone proves no package
  If it is @acme/paths 1.1.0, run \`bell add @acme/paths\`
warning  Not imported: 2 further crates, each a package of its own
  util in crates/util
  cli in .
warning  Without a counterpart in rattlebell.json
  BUILD.bazel: rattle_test = {"name":"t"}
warning  Not read, since only the other tool evaluates it
  BUILD.bazel:7 deps
  BUILD.bazel:9
warning  The registry did not answer every request
  No answer.
`,
    });
  });
});
