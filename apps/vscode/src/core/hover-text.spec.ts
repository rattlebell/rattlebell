import type { SpecAnsweredVersion } from '@rattlebell/resolver/range-judgment.fixtures';

import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import { rangeSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { EntryJudgment } from './entry-judgment.ts';

import { formatEntryHover } from './hover-text.ts';
import { judgeSpecEntry, SPEC_HTTP } from './judged-entries.fixtures.ts';

const REGISTRY_ORIGIN = 'https://registry.example';
const LINKED_HEADING = '[**&#64;acme&#47;http**](https://registry.example/packages/acme__http)';

const formatHover = (judgment: EntryJudgment, registryOrigin: string | null = REGISTRY_ORIGIN): string =>
{
  return formatEntryHover({ name: SPEC_HTTP, judgment: judgment, registryOrigin: registryOrigin });
};

// What a reader sees of a text whose characters became references.
const readReferences = (markdown: string): string =>
{
  return markdown.replaceAll(/&#(\d+);/gu, (_, codePoint: string) => String.fromCodePoint(Number(codePoint)));
};

describe('formatEntryHover', () =>
{
  it('shows what the range takes, its check, and the newest version', () =>
  {
    const versions: SpecAnsweredVersion[] = [
      { version: '1.0.0', deprecatedFor: 'Old.' },
      { version: '2.0.0' },
      { version: '2.1.0', platform: 'pending' },
    ];

    const hover = formatHover(judgeSpecEntry({ range: '^1.0.0', versions: versions }));

    expect(hover.startsWith(`${LINKED_HEADING}\n\n`)).toBe(true);
    expect(readReferences(hover)).toBe(`[**@acme/http**](https://registry.example/packages/acme__http)

An HTTP parser.

- The range takes **1.0.0**.
- Deprecated: @acme/http 1.0.0, succeeded by @acme/fetch: Old.
- @acme/http 2.0.0 is newer than what the range takes.
- Platform check of **1.0.0**: proved with Rattle Foundation 0.1.0-preview.3.
- Newest version: **2.1.0** (its check at the platform still runs).`);
  });

  it.each<{ newest: SpecAnsweredVersion; text: string; }>([
    { newest: { version: '3.0.0', deprecatedFor: 'Old.' }, text: '**3.0.0** (deprecated)' },
    {
      newest: { version: '3.0.0', deprecatedFor: 'Old.', platform: 'pending' },
      text: '**3.0.0** (deprecated; its check at the platform still runs)',
    },
  ])('says of the newest version $text', ({ newest, text }) =>
  {
    const hover = formatHover(judgeSpecEntry({ range: '^1.0.0', versions: [{ version: '1.0.0' }, newest] }));

    expect(readReferences(hover)).toContain(`- Newest version: ${text}.`);
  });

  it('says when the first version of the range comes of age', () =>
  {
    const hover = readReferences(
      formatHover(judgeSpecEntry({ range: '*', versions: [{ version: '1.0.0', isYoung: true }] })),
    );

    expect(hover).toContain(
      '- The range takes no version yet. The first one comes of age at 2026-06-01T23:00:00.000Z, in 23 hours.',
    );
  });

  it('says why the range takes nothing, and nothing of a version where none is published', () =>
  {
    expect(readReferences(formatHover(judgeSpecEntry({ range: '*', versions: [] }), null))).toBe(
      `**@acme/http**

- No published version of @acme/http satisfies the range.`,
    );
  });

  it.each<{ judgment: EntryJudgment; text: string; }>([
    {
      judgment: { kind: 'overridden', range: rangeSchema.parse('^2.0.0') },
      text: 'An entry of `overrides` replaces this range by **^2.0.0**.',
    },
    {
      judgment: { kind: 'unjudged', reason: { kind: 'path' } },
      text: 'A path dependency: bell takes it from its folder and not from the registry.',
    },
    {
      judgment: { kind: 'unjudged', reason: { kind: 'unreadable-value' } },
      text: 'The value of this entry does not read yet.',
    },
    {
      judgment: { kind: 'unjudged', reason: { kind: 'unreadable-override' } },
      text: 'The override of this package does not read yet, so it is open which range counts.',
    },
    {
      judgment: { kind: 'unjudged', reason: { kind: 'unreadable-rules', key: 'rattle' } },
      text: 'The key `rattle` does not read yet, and it decides which versions bell takes.',
    },
    {
      judgment: { kind: 'unjudged', reason: { kind: 'lookups-off' } },
      text: 'The registry is not asked, because the setting `rattlebell.registryLookups` is off.',
    },
    {
      judgment: { kind: 'unjudged', reason: { kind: 'compiler-not-listed', pin: SPEC_PIN } },
      text: `The registry does not list the compiler **${SPEC_PIN}**, so no version can be judged for it.`,
    },
  ])('says "$text"', ({ judgment, text }) =>
  {
    expect(readReferences(formatHover(judgment))).toBe(`${readReferences(LINKED_HEADING)}\n\n${text}`);
  });

  it('names the setting of the registry where it names none', () =>
  {
    expect(readReferences(formatHover({ kind: 'unjudged', reason: { kind: 'no-registry' } }, null))).toBe(
      `**@acme/http**

The registry is not asked, because the setting \`rattlebell.registry\` names none.`,
    );
  });

  it.each([
    '[x](command:workbench.action.quit)',
    '![x](https://evil.example/a.png)',
    '<img src=https://evil.example/a.png>',
    'https://evil.example www.evil.example a@evil.example',
    '`code` **bold** _a_ ~~b~~ &lt;b&gt; \\[x\\]',
    'a\n\n# b\n- c\r\n    d',
    '| a | b |\n| - | - |\n| c | d |',
  ])('forms no markup of %j, wherever a stranger wrote it', (hostile) =>
  {
    const hovers = [
      judgeSpecEntry({ range: '*', versions: [{ version: '1.0.0', description: hostile, deprecatedFor: hostile }] }),
      judgeSpecEntry({ range: '*', versions: [{ version: '1.0.0', yankedFor: hostile }] }),
      {
        kind: 'unjudged',
        reason: { kind: 'registry-failed', error: { code: 'internal', message: hostile, fix: hostile } },
      } as const,
    ].map((judgment) => formatHover(judgment));

    for (const hover of hovers)
    {
      const [heading, ...rest] = hover.split('\n\n');
      // Without the references and the bold of our own, plain words are left.
      const ownText = rest.join('\n').replaceAll(/&#\d+;/gu, '').replaceAll(/\*\*[A-Za-z0-9 ]*\*\*/gu, '');

      expect(heading).toBe(LINKED_HEADING);
      expect(ownText).toMatch(/^(?:(?:- )?[A-Za-z0-9 .:()]*(?:\n|$))+$/u);
      expect(rest.join('\n')).not.toMatch(/evil\.example|command:|https?:/u);
    }
  });
});
