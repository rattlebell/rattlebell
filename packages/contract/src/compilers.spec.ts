import { describe, expect, it } from 'vitest';

import {
  buildSpecAnthropicCompiler,
  buildSpecFoundationCompiler,
  SPEC_ANTHROPIC_COMMIT,
  SPEC_FOUNDATION_COMMIT,
  SPEC_FOUNDATION_VERSION,
} from './compilers.fixtures.ts';
import {
  COMPILER_PIN_FIX,
  compilerCommitSchema,
  compilerIdentitySchema,
  compilerKeySchema,
  compilerKeyToIdentity,
  compilerPinSchema,
  compilerPinToRelease,
  compilerTargetSchema,
  formatCompilerKey,
  formatCompilerPin,
  formatCompilerText,
  isCompilerOfRelease,
  isSameCompiler,
  parseCompilerPin,
  sortCompilersNewestFirst,
} from './compilers.ts';

const FOUNDATION_KEY = `rattle-foundation@${SPEC_FOUNDATION_VERSION}@${SPEC_FOUNDATION_COMMIT}@x86_64-linux`;
const ANTHROPIC_KEY = `anthropic@${SPEC_ANTHROPIC_COMMIT}@x86_64-linux`;

describe('compilerCommitSchema', () =>
{
  it.each([SPEC_FOUNDATION_COMMIT, '0'.repeat(40), 'f'.repeat(40)])('accepts %s', (text) =>
  {
    expect(compilerCommitSchema.safeParse(text).success).toBe(true);
  });

  it.each([
    SPEC_FOUNDATION_COMMIT.toUpperCase(),
    SPEC_FOUNDATION_COMMIT.slice(0, 7),
    `${SPEC_FOUNDATION_COMMIT}0`,
    'a'.repeat(64),
    'g'.repeat(40),
    ` ${SPEC_FOUNDATION_COMMIT}`,
    `${SPEC_FOUNDATION_COMMIT}\n`,
    'main',
    '',
  ])('refuses %j', (text) =>
  {
    expect(compilerCommitSchema.safeParse(text).success).toBe(false);
  });
});

describe('compilerTargetSchema', () =>
{
  it.each(['aarch64-linux', 'x86_64-darwin', 'x86_64-unknown-linux-gnu', ''])('refuses %j', (text) =>
  {
    expect(compilerTargetSchema.safeParse(text).success).toBe(false);
  });
});

describe('compilerIdentitySchema', () =>
{
  const foundation = buildSpecFoundationCompiler();
  const anthropic = buildSpecAnthropicCompiler();

  it('drops a field it does not know, as every answer of a newer registry may hold one', () =>
  {
    expect(compilerIdentitySchema.parse({ ...foundation, channel: 'preview' })).toEqual(foundation);
  });

  it.each([
    { case: 'a Foundation compiler without a version', compiler: { ...foundation, version: null } },
    { case: 'an Anthropic compiler with a version', compiler: { ...anthropic, version: '1.0.0' } },
    { case: 'a version with build metadata', compiler: { ...foundation, version: '0.1.0+linux' } },
  ])('refuses $case, and names the version', (testCase) =>
  {
    const parsed = compilerIdentitySchema.safeParse(testCase.compiler);

    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([['version']]);
  });

  it('refuses a distribution it does not know', () =>
  {
    expect(compilerIdentitySchema.safeParse({ ...foundation, distribution: 'somebody' }).success).toBe(false);
  });
});

describe('the key of a compiler', () =>
{
  it.each([
    { compiler: buildSpecFoundationCompiler(), key: FOUNDATION_KEY },
    { compiler: buildSpecAnthropicCompiler(), key: ANTHROPIC_KEY },
  ])('is $key, and gives the compiler back', (testCase) =>
  {
    const key = formatCompilerKey(testCase.compiler);

    expect(key).toBe(testCase.key);
    expect(compilerKeyToIdentity(key)).toEqual(testCase.compiler);
  });

  it('gives back a version that holds every sign a key could be split on by mistake', () =>
  {
    const compiler = buildSpecFoundationCompiler('1.0.0-rc.1-x86-64-linux.2');

    expect(compilerKeyToIdentity(formatCompilerKey(compiler))).toEqual(compiler);
  });

  it('tells one commit in two distributions apart', () =>
  {
    const foundation = buildSpecFoundationCompiler(SPEC_FOUNDATION_VERSION, SPEC_ANTHROPIC_COMMIT);

    expect(formatCompilerKey(foundation)).not.toBe(formatCompilerKey(buildSpecAnthropicCompiler()));
  });

  it.each([
    '',
    SPEC_FOUNDATION_COMMIT,
    `rattle-foundation@${SPEC_FOUNDATION_VERSION}`,
    `rattle-foundation@${SPEC_FOUNDATION_COMMIT}@x86_64-linux`,
    `anthropic@1.0.0@${SPEC_ANTHROPIC_COMMIT}@x86_64-linux`,
    `somebody@1.0.0@${SPEC_FOUNDATION_COMMIT}@x86_64-linux`,
    `${FOUNDATION_KEY}@`,
    `@${FOUNDATION_KEY}`,
    `anthropic@extra@more@${SPEC_ANTHROPIC_COMMIT}@x86_64-linux`,
    FOUNDATION_KEY.replace('x86_64', 'aarch64'),
    FOUNDATION_KEY.replaceAll('@', '-'),
    `${FOUNDATION_KEY}\n`,
  ])('is not %j', (text) =>
  {
    expect(compilerKeySchema.safeParse(text).success).toBe(false);
  });
});

describe('the pin of a compiler', () =>
{
  const pin = `rattle-foundation@${SPEC_FOUNDATION_VERSION}`;

  it('gives a release, and the release gives the pin back', () =>
  {
    const release = compilerPinToRelease(compilerPinSchema.parse(pin));

    expect(release).toEqual({ distribution: 'rattle-foundation', name: SPEC_FOUNDATION_VERSION });
    expect(formatCompilerPin(release)).toBe(pin);
  });

  it('is the text it was read from', () =>
  {
    expect(parseCompilerPin(pin)).toEqual({ success: true, value: pin });
  });

  it.each([
    { text: SPEC_ANTHROPIC_COMMIT, fault: 'is a commit alone, the form bell read before version 0.9.0' },
    { text: SPEC_FOUNDATION_VERSION, fault: 'is not a distribution and a version joined by @' },
    { text: `${pin}@${SPEC_FOUNDATION_COMMIT}`, fault: 'is not a distribution and a version joined by @' },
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
  ])('is not $text, which $fault', (testCase) =>
  {
    expect(parseCompilerPin(testCase.text)).toEqual({
      success: false,
      error: {
        code: 'invalid-request',
        message: `The compiler pin "${testCase.text}" ${testCase.fault}.`,
        fix: COMPILER_PIN_FIX,
      },
    });
  });

  it('picks each compiler of its version, whatever the commit, and none of another distribution', () =>
  {
    const release = compilerPinToRelease(compilerPinSchema.parse(pin));

    expect(isCompilerOfRelease(buildSpecFoundationCompiler(), release)).toBe(true);
    expect(isCompilerOfRelease(buildSpecFoundationCompiler(SPEC_FOUNDATION_VERSION, 'a'.repeat(40)), release))
      .toBe(true);
    expect(isCompilerOfRelease(buildSpecFoundationCompiler('0.1.0-preview.4'), release)).toBe(false);
    expect(isCompilerOfRelease(buildSpecAnthropicCompiler(), release)).toBe(false);
  });
});

describe('formatCompilerText', () =>
{
  it('names the distribution with the version, or with the short commit where it has none', () =>
  {
    expect(formatCompilerText(buildSpecFoundationCompiler())).toBe('Rattle Foundation 0.1.0-preview.3');
    expect(formatCompilerText(buildSpecAnthropicCompiler())).toBe('Anthropic 0123456');
  });
});

describe('isSameCompiler', () =>
{
  it('compares every part of the identity, whatever else the two values hold', () =>
  {
    const compiler = buildSpecFoundationCompiler();
    const compilerWithState = { ...compiler, state: 'accepted' };

    expect(isSameCompiler(compiler, compilerWithState)).toBe(true);
    expect(isSameCompiler(compiler, buildSpecFoundationCompiler('0.1.0-preview.4'))).toBe(false);
    expect(isSameCompiler(compiler, buildSpecFoundationCompiler(SPEC_FOUNDATION_VERSION, 'a'.repeat(40)))).toBe(false);
    expect(isSameCompiler(compiler, buildSpecAnthropicCompiler(SPEC_FOUNDATION_COMMIT))).toBe(false);
  });
});

describe('sortCompilersNewestFirst', () =>
{
  it('sorts by the semantic version, and puts the default distribution before the others', () =>
  {
    const compilers = [
      buildSpecAnthropicCompiler(),
      ...['0.1.0-preview.9', '0.1.0-preview.10', '0.2.0-preview.1', '0.1.0'].map((version) =>
      {
        return buildSpecFoundationCompiler(version);
      }),
    ];

    const sorted = sortCompilersNewestFirst(compilers.map((compiler) => ({ compiler: compiler })));

    expect(sorted.map((entry) => formatCompilerText(entry.compiler))).toEqual([
      'Rattle Foundation 0.2.0-preview.1',
      'Rattle Foundation 0.1.0',
      'Rattle Foundation 0.1.0-preview.10',
      'Rattle Foundation 0.1.0-preview.9',
      'Anthropic 0123456',
    ]);
  });

  it('keeps the given order of what no version tells apart, and leaves the given list as it is', () =>
  {
    const entries = [
      { compiler: buildSpecAnthropicCompiler('b'.repeat(40)) },
      { compiler: buildSpecAnthropicCompiler('a'.repeat(40)) },
      { compiler: buildSpecFoundationCompiler(SPEC_FOUNDATION_VERSION, 'd'.repeat(40)) },
      { compiler: buildSpecFoundationCompiler(SPEC_FOUNDATION_VERSION, 'c'.repeat(40)) },
    ];
    const given = [...entries];

    expect(sortCompilersNewestFirst(entries).map((entry) => entry.compiler.commit[0])).toEqual(['d', 'c', 'b', 'a']);
    expect(entries).toEqual(given);
  });
});
