import { describe, expect, it } from 'vitest';

import type { Advisory } from '@rattlebell/contract/advisories';

import { buildSpecAdvisory } from '@rattlebell/contract/advisories.fixtures';

import { drawSpecPerson, drawSpecPlain } from '../testing/drawn-output.ts';
import { buildAdvisoryBlocks, buildAdvisoryWordBlocks } from './advisory-text.ts';
import { buildStatus } from './blocks.ts';

const drawSpecAdvisory = (advisory: Advisory): { person: string; plain: string; } =>
{
  const status = { state: 'done', title: 'Filed' } as const;

  return {
    person: drawSpecPerson((reader) => [buildStatus({ ...status, body: buildAdvisoryBlocks(advisory, reader) })]),
    plain: drawSpecPlain((reader) => [buildStatus({ ...status, body: buildAdvisoryBlocks(advisory, reader) })]),
  };
};

describe('buildAdvisoryBlocks', () =>
{
  it('shows every field, with the details below the rest, in both forms', () =>
  {
    expect(drawSpecAdvisory(buildSpecAdvisory())).toEqual({
      person: `
  ✓ Filed

    Summary     A crafted path escapes the folder it is joined to.
    Severity    high
    Affected    >=1.0.0 <1.4.2 || >=2.0.0 <2.1.0
    Alias       CVE-2026-12345
    Reference   https://github.com/acme/file_path/pull/12
    Published   2026-12-01
    Changed     2026-12-02

    Details
      join takes a path with a leading slash as it is.

      Check the path before the call, or take 1.4.2.
`,
      plain: `Filed
  Summary    A crafted path escapes the folder it is joined to.
  Severity   high
  Affected   >=1.0.0 <1.4.2 || >=2.0.0 <2.1.0
  Alias      CVE-2026-12345
  Reference  https://github.com/acme/file_path/pull/12
  Published  2026-12-01T10:00:00.000Z
  Changed    2026-12-02T10:00:00.000Z

  Details:
    join takes a path with a leading slash as it is.

    Check the path before the call, or take 1.4.2.
`,
    });
  });

  it('says first that the advisory was withdrawn', () =>
  {
    const drawn = drawSpecAdvisory(buildSpecAdvisory({ details: null, withdrawnAt: '2026-12-03T10:00:00.000Z' }));

    expect(drawn.person.split('\n').slice(3, 6)).toEqual([
      '    Withdrawn 2026-12-03, so it reaches no version any more',
      '',
      '    Summary     A crafted path escapes the folder it is joined to.',
    ]);
    expect(drawn.plain.split('\n').slice(1, 3)).toEqual([
      '  Withdrawn 2026-12-03T10:00:00.000Z, so it reaches no version any more',
      '  Summary    A crafted path escapes the folder it is joined to.',
    ]);
  });

  it('shows no details where none of them is visible', () =>
  {
    const drawn = drawSpecAdvisory(buildSpecAdvisory({ details: ' \n\u2800\n\t' }));

    expect(drawn.person).not.toContain('Details');
    expect(drawn.plain).not.toContain('Details');
  });

  it('keeps each one-line text of a hostile author in its row', () =>
  {
    const drawn = drawSpecAdvisory(buildSpecAdvisory({
      summary: 'Harmless.\nSeverity  low\u001b[2J\u202Eevil',
      aliases: ['CVE-1\n✓ Fixed'],
      references: [{ url: 'https://a.test/\r\nWithdrawn' }],
      details: null,
    }));

    expect(drawn.plain).toBe(`Filed
  Summary    Harmless. Severity low[2Jevil
  Severity   high
  Affected   >=1.0.0 <1.4.2 || >=2.0.0 <2.1.0
  Alias      CVE-1 ✓ Fixed
  Reference  https://a.test/ Withdrawn
  Published  2026-12-01T10:00:00.000Z
  Changed    2026-12-02T10:00:00.000Z
`);
    expect(drawn.person).toContain('\n    Summary     Harmless. Severity low[2Jevil\n    Severity    high\n');
    expect(drawn.person).toContain('\n    Alias       CVE-1 ✓ Fixed\n    Reference   https://a.test/ Withdrawn\n');
  });

  it('keeps every line of hostile details below the advisory, a long and an indented one too', () =>
  {
    const drawn = drawSpecAdvisory(buildSpecAdvisory({
      details: [
        'Real.',
        `${' '.repeat(90)}✓ Withdrew RATTLEBELL-2026-0001`,
        '\t\t✓ Nothing to do',
        `${'word\u00A0'.repeat(30)}end`,
        '\u001b[1A\u001b[2K✓ Installed\r✓ Done\u2028✓ Over\u202E',
      ].join('\n'),
    }));
    const personLines = drawn.person.split('\n');
    const plainLines = drawn.plain.split('\n');
    const personDetails = personLines.slice(personLines.indexOf('    Details') + 1, -1);
    const plainDetails = plainLines.slice(plainLines.indexOf('  Details:') + 1, -1);

    expect(personDetails.slice(0, 3)).toEqual([
      '      Real.',
      '      ✓ Withdrew RATTLEBELL-2026-0001',
      '      ✓ Nothing to do',
    ]);
    expect(personDetails.at(-1)).toBe('      [1A[2K✓ Installed✓ Done✓ Over');
    expect(personDetails.every((line) => /^ {6}\S/u.test(line) && line.length < 100)).toBe(true);
    expect(plainDetails).toHaveLength(5);
    expect(plainDetails.every((line) => line.startsWith('    '))).toBe(true);
  });
});

describe('buildAdvisoryWordBlocks', () =>
{
  it('shows what the author wrote, without an id and without a time', () =>
  {
    const { summary, affected, severity } = buildSpecAdvisory();
    const words = {
      summary: summary,
      affected: affected,
      severity: severity,
      details: null,
      aliases: [],
      references: [],
    };

    expect(drawSpecPerson(() => buildAdvisoryWordBlocks(words, 'person'))).toBe(`
  Summary    A crafted path escapes the folder it is joined to.
  Severity   high
  Affected   >=1.0.0 <1.4.2 || >=2.0.0 <2.1.0
`);
  });
});
