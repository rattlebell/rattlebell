import { describe, expect, it } from 'vitest';

import type { SourceLint } from '@rattlebell/contract/lint-command';

import { parseJsonText } from '@rattlebell/contract/json-text';
import { versionSchema } from '@rattlebell/contract/versions';

import { formatLintSarif } from './lint-sarif.ts';

const version = versionSchema.parse('1.2.3');
const contract: SourceLint = {
  name: 'always_true',
  subject: 'contract',
  level: 'warning',
  message: 'ensures { ⊤ }',
  suggestion: 'say what {0} returns',
  place: { path: 'src/π #1%.rt', line: 4, column: 8 },
};

describe('formatLintSarif', () =>
{
  it('keeps compiler messages literal and source positions in code points relative to the project', () =>
  {
    const text = formatLintSarif([contract, { ...contract, place: null }], version);

    expect(text.endsWith('\n')).toBe(true);
    expect(parseJsonText(text)).toMatchObject({
      version: '2.1.0',
      runs: [{
        tool: { driver: { name: 'bell lint', version: '1.2.3', rules: [{ id: 'always_true' }] } },
        columnKind: 'unicodeCodePoints',
        results: [
          {
            ruleId: 'always_true',
            level: 'error',
            message: { text: 'ensures {{ ⊤ }}\nSuggestion: say what {{0}} returns' },
            locations: [{
              physicalLocation: {
                artifactLocation: { uri: 'src/%CF%80%20%231%25.rt', uriBaseId: 'SRCROOT' },
                region: { startLine: 4, startColumn: 8 },
              },
            }],
            properties: { subject: 'contract', compilerLevel: 'warning' },
          },
          { ruleId: 'always_true', locations: [] },
        ],
      }],
    });
  });

  it('distinguishes a denial from an ordinary warning with the same rule', () =>
  {
    const lint: SourceLint = { ...contract, name: 'dead_code', subject: 'code', message: 'unused', suggestion: null };
    const text = formatLintSarif([lint, { ...lint, level: 'error' }], version);

    expect(parseJsonText(text)).toMatchObject({
      runs: [{
        tool: { driver: { rules: [{ id: 'dead_code' }] } },
        results: [
          { level: 'warning', message: { text: 'unused' } },
          { level: 'error', properties: { subject: 'code', compilerLevel: 'error' } },
        ],
      }],
    });
  });

  it.each(['/work/lib.rt', 'C:/work/lib.rt', '../lib.rt', 'src/../other.rt', 'src/\\lib.rt', 'src/\ud800.rt'])(
    'keeps the finding without a link for a path outside the project format, %j',
    (path) =>
    {
      const lint = { ...contract, place: { path: path, line: 1, column: 1 } };

      expect(parseJsonText(formatLintSarif([lint], version))).toMatchObject({
        runs: [{ results: [{ ruleId: 'always_true', locations: [] }] }],
      });
    },
  );
});
