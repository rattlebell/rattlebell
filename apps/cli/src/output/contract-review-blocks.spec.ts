import { describe, expect, it } from 'vitest';

import type { ReviewedPackage } from '../resolve/contracts/contract-review.ts';
import type { HeldBackPackage } from '../resolve/contracts/held-back-packages.ts';
import type { OutputReader } from './blocks.ts';

import { buildSpecVersionAdvisory } from '@rattlebell/contract/package-document.fixtures';

import {
  buildSpecLostClause,
  buildSpecReviewedPackage,
  buildSpecUncomparedPackage,
} from '../resolve/contracts/contract-review.fixtures.ts';
import { toSpecName, toSpecVersion } from '../testing/dependency-commands.ts';
import { drawSpecPerson, drawSpecPlain } from '../testing/drawn-output.ts';
import { formatContractNotice, listContractReviewBlocks } from './contract-review-blocks.ts';

const jsonMove = { name: 'json', previousVersion: '1.4.0', version: '2.0.0' };
const httpMove = { name: 'acme__http', previousVersion: '1.0.0', version: '1.1.0' };

const LIMIT_LINES = `This compares texts and proves nothing: whether a new clause implies the old one stays unknown
Not compared: constants, statics, type aliases, traits, macros, what another crate declares, and the definitions a clause names
`;

const buildSpecBlocks = (
  packages: ReviewedPackage[],
  fields: { heldBack?: HeldBackPackage[]; isDryRun?: boolean; } = {},
) =>
{
  return (reader: OutputReader) =>
  {
    return listContractReviewBlocks({
      contracts: { packages: packages },
      heldBack: fields.heldBack ?? null,
      isDryRun: fields.isDryRun ?? false,
      reader: reader,
    });
  };
};

const weakenedPackages = [
  buildSpecReviewedPackage(httpMove, [
    buildSpecLostClause('acme__http::get'),
    buildSpecLostClause('acme__http::put', 'unknown'),
    buildSpecLostClause('acme__http::len', 'added'),
  ]),
  buildSpecReviewedPackage(jsonMove, [
    buildSpecLostClause('json::parse', 'breaking'),
    buildSpecLostClause('json::write'),
  ]),
];

const buildHeldBack = (fields: Partial<HeldBackPackage> = {}): HeldBackPackage =>
{
  return {
    name: toSpecName('json'),
    lockedVersion: toSpecVersion('1.4.0'),
    tookVersion: toSpecVersion('1.5.0'),
    heldBackVersion: toSpecVersion('2.0.0'),
    causes: [
      buildSpecReviewedPackage(jsonMove, [
        buildSpecLostClause('json::parse', 'breaking'),
        buildSpecLostClause('json::write'),
      ]),
    ],
    isCauseKnown: true,
    fixedAdvisories: [],
    updateCommand: 'bell update json',
    updateCommandProject: 'updated',
    ...fields,
  };
};

describe('listContractReviewBlocks', () =>
{
  it('says what breaks callers first, each change with its move, and the limits once below', () =>
  {
    expect(drawSpecPlain(buildSpecBlocks(weakenedPackages))).toBe(
      `warning  Breaks callers: 1 change in 1 package
  json 1.4.0 → 2.0.0: json::parse: clause ensures gone
    was: result ≡ x + x
  What only moved to another path shows as gone, and as new at that path
warning  Promises less, or asks for more: 2 changes in 2 packages
  @acme/http 1.0.0 → 1.1.0: acme__http::get: clause ensures gone
    was: result ≡ x + x
  json 1.4.0 → 2.0.0: json::write: clause ensures gone
    was: result ≡ x + x
warning  Unknown: 1 change in 1 package
  @acme/http 1.0.0 → 1.1.0: acme__http::put: clause ensures gone
    was: result ≡ x + x
  The texts differ, and nothing proves that a caller, or whoever implements a trait, keeps what it had
${LIMIT_LINES}`,
    );
  });

  it('says the same to a person', () =>
  {
    expect(drawSpecPerson(buildSpecBlocks(weakenedPackages))).toBe(`
  ▲ Breaks callers: 1 change in 1 package
    json 1.4.0 → 2.0.0: json::parse: clause ensures gone
      was: result ≡ x + x
    What only moved to another path shows as gone, and as new at that path

  ▲ Promises less, or asks for more: 2 changes in 2 packages
    @acme/http 1.0.0 → 1.1.0: acme__http::get: clause ensures gone
      was: result ≡ x + x
    json 1.4.0 → 2.0.0: json::write: clause ensures gone
      was: result ≡ x + x

  ▲ Unknown: 1 change in 1 package
    @acme/http 1.0.0 → 1.1.0: acme__http::put: clause ensures gone
      was: result ≡ x + x
    The texts differ, and nothing proves that a caller, or whoever implements a trait, keeps what
    it had

  This compares texts and proves nothing: whether a new clause implies the old one stays unknown
  Not compared: constants, statics, type aliases, traits, macros, what another crate declares, and
  the definitions a clause names
`);
  });

  it('counts what it leaves out of many changes for a person, with the call that lists them', () =>
  {
    const changes = Array.from({ length: 7 }, (_, index) => buildSpecLostClause(`json::part_${index}`));
    const buildBlocks = buildSpecBlocks([buildSpecReviewedPackage(jsonMove, changes)]);
    const text = drawSpecPerson(buildBlocks);

    expect(text).toContain('7 changes in 1 package');
    expect(text).toContain('json::part_4');
    expect(text).not.toContain('json::part_5');
    expect(text).toContain('json 1.4.0 → 2.0.0: 2 more changes, which b diff json@1.4.0 json@2.0.0 lists');
    expect(drawSpecPerson(buildBlocks, { isVerbose: true })).toContain('json::part_6');
    expect(drawSpecPlain(buildBlocks)).toContain('json::part_6');
  });

  it('names the packages of one reason together, and says nothing of limits where nothing was compared', () =>
  {
    const offline = { reason: 'bell is offline.', fix: 'Run `bell update` without `--offline`.' };
    const uncompared = [
      buildSpecUncomparedPackage(httpMove, offline),
      buildSpecUncomparedPackage(jsonMove, offline),
      buildSpecUncomparedPackage({ ...jsonMove, name: 'yaml' }),
    ];

    expect(drawSpecPlain(buildSpecBlocks(uncompared))).toBe(
      `warning  Could not compare the contracts of 3 packages
  @acme/http 1.0.0 → 1.1.0, json 1.4.0 → 2.0.0: bell is offline.
  Fix: Run \`bell update\` without \`--offline\`.
  yaml 1.4.0 → 2.0.0: The registry holds no contracts of yaml 2.0.0.
  Fix: Run \`bell diff yaml@1.4.0 yaml@2.0.0\`.
`,
    );
  });

  it('never calls an update harmless beside a package it could not compare', () =>
  {
    const text = drawSpecPlain(buildSpecBlocks([
      buildSpecReviewedPackage(httpMove, []),
      buildSpecUncomparedPackage(jsonMove),
    ]));

    expect(text).toContain('Could not compare the contracts of 1 package\n');
    expect(text).not.toContain('No update weakens a contract');
  });

  it.each([
    { packages: [buildSpecReviewedPackage(httpMove, [])], countText: '1 package' },
    {
      packages: [
        buildSpecReviewedPackage(httpMove, [buildSpecLostClause('acme__http::get', 'note')]),
        buildSpecReviewedPackage(jsonMove, []),
      ],
      countText: '2 packages',
    },
  ])('says in one line that nothing weakened in $countText', (example) =>
  {
    expect(drawSpecPlain(buildSpecBlocks(example.packages))).toBe(
      `No update weakens a contract: compared ${example.countText}\n${LIMIT_LINES}`,
    );
  });

  it('answers no block where no package moved and none was held back', () =>
  {
    const reader: OutputReader = { form: 'plain', isVerbose: false, platform: 'linux' };

    expect(buildSpecBlocks([])(reader)).toEqual([]);
    expect(buildSpecBlocks([], { heldBack: [] })(reader)).toEqual([]);
  });

  it('says which version it held back, why, and how to take it', () =>
  {
    expect(drawSpecPlain(buildSpecBlocks([], { heldBack: [buildHeldBack()] }))).toBe(
      `warning  Held back for their contracts: 1 package
  json 1.4.0 → 1.5.0, held back from 2.0.0
    Breaks callers: json 1.4.0 → 2.0.0: json::parse: clause ensures gone
    was: result ≡ x + x
    1 more change may take something from a caller. \`bell diff json@1.4.0 json@2.0.0\` shows every change
    \`bell update json\` takes 2.0.0 anyway
${LIMIT_LINES}`,
    );
  });

  it('counts several held back packages, and says why one was not compared', () =>
  {
    const uncompared = buildHeldBack({
      tookVersion: toSpecVersion('1.4.0'),
      causes: [buildSpecUncomparedPackage(jsonMove)],
    });
    const text = drawSpecPlain(buildSpecBlocks([], { heldBack: [buildHeldBack(), uncompared] }));

    expect(text).toContain('Held back for their contracts: 2 packages\n');
    expect(text).toContain(`  json stays at 1.4.0, held back from 2.0.0
    Not compared: json 1.4.0 → 2.0.0: The registry holds no contracts of json 2.0.0.
    Fix: Run \`bell diff json@1.4.0 json@2.0.0\`.
    \`bell update json\` takes 2.0.0 anyway
`);
  });

  it('names the package that keeps another one back, and the other versions left out', () =>
  {
    const cause = buildSpecReviewedPackage(httpMove, [buildSpecLostClause('acme__http::get')]);
    const furtherCauses = ['1.0.7', '1.0.6', '1.0.5', '1.0.4', '1.0.3', '1.0.2'].map((version) =>
    {
      return buildSpecReviewedPackage({ ...httpMove, version: version }, [buildSpecLostClause('acme__http::get')]);
    });
    const heldBack = [
      buildHeldBack({
        causes: [cause, ...furtherCauses],
        updateCommand: 'bell update json @acme/http',
      }),
    ];

    expect(drawSpecPlain(buildSpecBlocks([], { heldBack: heldBack }))).toContain(
      `    @acme/http keeps it back
    Promises less, or asks for more: @acme/http 1.0.0 → 1.1.0: acme__http::get: clause ensures gone
    was: result ≡ x + x
    \`bell diff @acme/http@1.0.0 @acme/http@1.1.0\` shows every change
    Left out as well: @acme/http 1.0.7, @acme/http 1.0.6, @acme/http 1.0.5, @acme/http 1.0.4, @acme/http 1.0.3, @acme/http 1.0.2
    \`bell update json @acme/http\` takes 2.0.0 anyway
`,
    );
    expect(drawSpecPerson(buildSpecBlocks([], { heldBack: heldBack }), { columns: 200 })).toContain(
      '@acme/http 1.0.3, and 1 more',
    );
  });

  it('marks a version left out that nobody could compare, behind the first one that was compared', () =>
  {
    const compared = buildSpecReviewedPackage(jsonMove, [buildSpecLostClause('json::parse', 'breaking')]);
    const uncompared = buildSpecUncomparedPackage({ ...jsonMove, previousVersion: '1.4.0', version: '1.5.0' });
    const heldBack = [buildHeldBack({ causes: [compared, uncompared] })];

    expect(drawSpecPlain(buildSpecBlocks([], { heldBack: heldBack }))).toContain(
      '    Left out as well: json 1.5.0 (not compared)\n',
    );
  });

  it('names every version but the locked one where that one has no contracts', () =>
  {
    const compared = buildSpecReviewedPackage(jsonMove, [buildSpecLostClause('json::parse', 'breaking')]);
    const uncompared = buildSpecUncomparedPackage(httpMove, { versionWithoutContracts: toSpecVersion('1.0.0') });
    const heldBack = [
      buildHeldBack({ causes: [compared, uncompared] }),
      buildHeldBack({ causes: [compared, uncompared], isCauseKnown: false }),
    ];
    const text = drawSpecPlain(buildSpecBlocks([], { heldBack: heldBack }));

    expect(text).toContain('    Left out as well: every version of @acme/http but 1.0.0 (not compared)\n');
    expect(text).toContain('keeps it back: json 2.0.0, every version of @acme/http but 1.0.0 (not compared)\n');
  });

  it('says that nothing tells which version left out keeps the package back, and names none as the cause', () =>
  {
    const codec = buildSpecReviewedPackage({ name: 'codec', previousVersion: '1.0.0', version: '1.1.0' }, [
      buildSpecLostClause('codec::encode'),
    ]);
    const json = buildSpecUncomparedPackage({ name: 'json', previousVersion: '1.0.0', version: '1.1.0' });
    const heldBack = [buildHeldBack({ causes: [codec, json], isCauseKnown: false })];
    const text = drawSpecPlain(buildSpecBlocks([], { heldBack: heldBack }));

    expect(text).toContain(
      '    Nothing tells which version left out keeps it back: codec 1.1.0, json 1.1.0 (not compared)\n',
    );
    expect(text).toContain('    `bell update json` takes 2.0.0 anyway\n');
    expect(text).not.toContain('codec keeps it back');
    expect(text).not.toContain('json keeps it back');
    expect(text).not.toContain('Breaks callers');
    expect(text).not.toContain('Left out as well');
  });

  it('counts the versions left out past the limit for a person, when nothing tells which keeps the package back', () =>
  {
    const buildCause = (index: number): ReviewedPackage =>
    {
      return buildSpecUncomparedPackage({ name: 'json', previousVersion: '1.0.0', version: `1.1.${index}` });
    };
    const heldBack = [buildHeldBack({
      causes: [buildCause(0), ...[1, 2, 3, 4, 5].map(buildCause)],
      isCauseKnown: false,
    })];
    // A person sees the line wrapped, so the words are compared as one line.
    const text = drawSpecPerson(buildSpecBlocks([], { heldBack: heldBack })).replaceAll(/\s+/gu, ' ');

    expect(text).toContain('Nothing tells which version left out keeps it back: json 1.1.0 (not compared), ');
    expect(text).toContain('json 1.1.4 (not compared), and 1 more');
    expect(text).not.toContain('json 1.1.5');
  });

  it('says that a held back version fixes a security advisory, whose message stays on one line', () =>
  {
    const advisory = { ...buildSpecVersionAdvisory(), message: 'Slow.\nwarning  \u001b[31mforged\r\u202e' };
    const affected = { name: toSpecName('acme__http'), version: toSpecVersion('1.0.0'), advisory: advisory };
    const heldBack = [buildHeldBack({ fixedAdvisories: [affected] })];

    expect(drawSpecPlain(buildSpecBlocks([], { heldBack: heldBack }))).toContain(
      '    Left out with it: the fix of the security advisory RATTLEBELL-2026-0001 (high), which reaches @acme/http 1.0.0: Slow. warning [31mforged\n',
    );
  });

  it('foresees in a dry run what holds after the update', () =>
  {
    const heldBack = [buildHeldBack({ tookVersion: toSpecVersion('1.4.0') })];
    const text = drawSpecPlain(buildSpecBlocks([], { heldBack: heldBack, isDryRun: true }));

    expect(text).toContain('  json would stay at 1.4.0, held back from 2.0.0\n');
    expect(text).toContain('    After the update, `bell update json` takes 2.0.0 anyway\n');
  });

  it.each([
    {
      isDryRun: false,
      line: 'On the project from before this update, `bell update --latest` takes 2.0.0',
    },
    // The project still is that one.
    { isDryRun: true, line: '`bell update --latest` takes 2.0.0 anyway' },
  ])('names the project from before for a command that takes the version there, with dry run $isDryRun', (example) =>
  {
    const heldBack = [
      buildHeldBack({ updateCommand: 'bell update --latest', updateCommandProject: 'previous' }),
    ];
    const text = drawSpecPlain(buildSpecBlocks([], { heldBack: heldBack, isDryRun: example.isDryRun }));

    expect(text).toContain(`\n    ${example.line}\n`);
  });

  it('keeps a hostile reason and fix on one line, in the review and in what was held back', () =>
  {
    const hostile = buildSpecUncomparedPackage(jsonMove, {
      reason: 'Down.\nNo update\u001b[2J',
      fix: 'Wait.\r\u202eforged',
    });
    const text = drawSpecPlain(buildSpecBlocks([hostile], { heldBack: [buildHeldBack({ causes: [hostile] })] }));

    expect(text).toContain('  json 1.4.0 → 2.0.0: Down. No update[2J\n  Fix: Wait. forged\n');
    expect(text).toContain('    Not compared: json 1.4.0 → 2.0.0: Down. No update[2J\n    Fix: Wait. forged\n');
  });
});

describe('formatContractNotice', () =>
{
  it('names each package whose contracts weaken with its worst change, what breaks callers first', () =>
  {
    const unknownPackage = buildSpecReviewedPackage({ ...jsonMove, name: 'yaml' }, [
      buildSpecLostClause('yaml::parse', 'unknown'),
    ]);

    expect(formatContractNotice({ packages: [...weakenedPackages, unknownPackage] })).toBe(
      'Weakens a contract, or may: json 1.4.0 → 2.0.0 (breaks callers); @acme/http 1.0.0 → 1.1.0 (promises less, or asks for more); yaml 1.4.0 → 2.0.0 (unknown)',
    );
  });

  it('counts the rest of many packages', () =>
  {
    const packages = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) =>
    {
      return buildSpecReviewedPackage({ ...jsonMove, name: `json_${name}` }, [buildSpecLostClause('json::parse')]);
    });

    expect(formatContractNotice({ packages: packages })).toMatch(/json_e [^;]+, and 1 more$/u);
  });

  it('is silent where nothing weakened, also beside a package nobody could compare', () =>
  {
    expect(formatContractNotice({ packages: [] })).toBeNull();
    expect(formatContractNotice({
      packages: [
        buildSpecReviewedPackage(httpMove, [buildSpecLostClause('acme__http::get', 'added')]),
        buildSpecUncomparedPackage(jsonMove),
      ],
    })).toBeNull();
  });
});
