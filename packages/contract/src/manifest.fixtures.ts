import type { z } from 'zod';

import type { ProjectManifest } from './manifest.ts';

import {
  SPEC_ANTHROPIC_COMMIT,
  SPEC_FOUNDATION_COMMIT,
  SPEC_FOUNDATION_VERSION,
  SPEC_PIN,
} from './compilers.fixtures.ts';
import { projectManifestSchema } from './manifest.ts';

export type SpecProjectManifestFields = Partial<Omit<z.input<typeof projectManifestSchema>, 'name'>>;

export const buildSpecProjectManifest = (name: string, fields: SpecProjectManifestFields = {}): ProjectManifest =>
{
  return projectManifestSchema.parse({
    name: name,
    version: '1.0.0',
    description: 'A package of a spec.',
    license: 'MIT',
    ...fields,
  });
};

// The texts of each rule run through the schema that owns the rule, in its own spec, and through the JSON Schema of the
// manifest, in manifest-json-schema.spec.ts, so a new text tests both.

export const specManifestFields = {
  name: 'acme__demo',
  version: '1.0.0',
  description: 'A demo package.',
  license: 'MIT',
};

export const packageNameTexts = {
  accepted: [
    'serde',
    'file_path',
    'a1',
    'acme__file_path',
    'my_org__x',
    'acme__2fa',
    'acme__std',
    'file__path',
    'a'.repeat(64),
    `${'a'.repeat(39)}__${'b'.repeat(64)}`,
  ],
  refused: [
    { text: 'Serde', reason: 'upper-case' },
    { text: '', reason: 'not letters and digits' },
    { text: 'file-path', reason: 'not letters and digits' },
    { text: '_x', reason: 'not letters and digits' },
    { text: 'x_', reason: 'not letters and digits' },
    { text: 'a__', reason: 'not letters and digits' },
    { text: '__a', reason: 'not letters and digits' },
    { text: 'acme___x', reason: 'not letters and digits' },
    { text: 'a__b__c', reason: 'not letters and digits' },
    { text: '2org__x', reason: 'not letters and digits' },
    { text: '2fa', reason: 'starts with a digit' },
    { text: 'std', reason: 'library crate' },
    { text: 'crate', reason: 'keyword' },
    { text: 'a'.repeat(65), reason: 'longer than' },
    { text: `${'a'.repeat(40)}__x`, reason: 'longer than' },
    { text: `acme__${'b'.repeat(65)}`, reason: 'longer than' },
  ],
};

export const scriptNameTexts = {
  accepted: ['dev', 'docs:build', 'Build-All', 'test_unit', 'v1.2', '2048', 'constructor', 'a'.repeat(64)],
  refused: ['', '-dev', '--release', '_dev', '.dev', ':dev', 'a b', 'dev\n', '@acme/http', 'dév', 'a'.repeat(65)],
};

export const versionTexts = {
  accepted: ['1.2.3', '0.0.1', '1.0.0-rc.1'],
  refused: ['v1.2.3', '1.2', '=1.2.3', ' 1.2.3', '1.2.3 ', '^1.2.3', '1.0.0+build.5', '1.0.0-01', ''],
};

export const rangeTexts = {
  accepted: ['^1.2.3', '~1.2', '>=1.0.0 <2.0.0', '1.x', '*', '1.2.3'],
  refused: ['', 'latest', '../foo', 'git+https://example.com/x.git'],
};

export const compilerPinTexts = {
  accepted: [SPEC_PIN],
  refused: [
    { text: SPEC_ANTHROPIC_COMMIT, fault: 'is a commit alone, the form bell read before version 0.9.0' },
    { text: SPEC_FOUNDATION_VERSION, fault: 'is not a distribution and a version joined by @' },
    {
      text: `${SPEC_PIN}@${SPEC_FOUNDATION_COMMIT}`,
      fault: 'is not a distribution and a version joined by @',
    },
    { text: '', fault: 'is not a distribution and a version joined by @' },
    {
      text: 'somebody@1.0.0',
      fault: 'names no distribution of Rattle; the known ones are rattle-foundation, anthropic',
    },
    { text: 'rattle-foundation@v0.1.0', fault: 'names no semantic version of its distribution' },
    { text: 'rattle-foundation@^0.1.0', fault: 'names no semantic version of its distribution' },
    { text: `rattle-foundation@${SPEC_FOUNDATION_COMMIT}`, fault: 'names no semantic version of its distribution' },
    { text: 'anthropic@1.0.0', fault: 'names no full commit of its distribution, which has no versions' },
    { text: `anthropic@${SPEC_ANTHROPIC_COMMIT}`, fault: 'names a distribution rattlebell no longer supports' },
  ],
};

export const packagePathTexts = {
  accepted: ['docs/OVERVIEW.md'],
  refused: ['../OVERVIEW.md', 'docs/../../OVERVIEW.md', '/OVERVIEW.md', 'docs\\OVERVIEW.md', ''],
};

export const scriptCommands = {
  acceptedByName: {
    'serve': 'bell run --bin serve -- --port 8000',
    'docs:build': 'printf "%s\t%s" a b',
    'constructor': 'true',
    'check': 'bell check && bell publish',
    'greet': 'echo "Grüße 👋"',
  },
  refused: [
    '',
    ' ',
    '\t',
    'echo a\necho b',
    'echo a\r',
    'echo \0',
    'echo a\u2028echo b',
    'echo a\u2029echo b',
    'echo a # \u202Eb',
    'echo a # \u2066b\u2069',
    7,
    null,
    ['echo', 'a'],
  ],
};
