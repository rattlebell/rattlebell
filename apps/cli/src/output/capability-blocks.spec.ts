import { describe, expect, it } from 'vitest';

import type { CapabilityFinding, InheritedCapability } from '@rattlebell/contract/capabilities';

import type { CapabilitiesResult, ListedPackage } from '../resolve/capabilities/capability-list.ts';
import type { CapabilityReview, GainedPackage } from '../resolve/capabilities/capability-review.ts';

import {
  buildCapabilityReading,
  computePackageCapabilities,
  listCapabilityGains,
} from '@rattlebell/contract/capabilities';

import { buildSpecReading, specUnreadError } from '../testing/capability-readings.ts';
import { toSpecName, toSpecVersion } from '../testing/dependency-commands.ts';
import { drawSpecPerson, drawSpecPlain } from '../testing/drawn-output.ts';
import { formatCapabilityNotice, listCapabilitiesBlocks, listCapabilityReviewBlocks } from './capability-blocks.ts';

const nothingInherited: InheritedCapability[] = [
  { capability: 'any-io', state: 'absent' },
  { capability: 'contract-io', state: 'absent' },
  { capability: 'foreign-code', state: 'absent' },
];

const buildListed = (
  name: string,
  own: CapabilityFinding[],
  fields: Partial<Pick<ListedPackage, 'source' | 'throughDependencies'>> = {},
): ListedPackage =>
{
  return {
    name: toSpecName(name),
    version: toSpecVersion('1.0.0'),
    source: 'registry',
    own: own,
    throughDependencies: nothingInherited,
    ...fields,
  };
};

const buildResult = (packages: ListedPackage[], fields: Partial<CapabilitiesResult> = {}): CapabilitiesResult =>
{
  return { projectName: toSpecName('app'), packages: packages, unread: [], unchecked: [], ...fields };
};

const quietFindings = computePackageCapabilities({ reading: buildSpecReading('text'), isProved: true });
const reachingFindings = computePackageCapabilities({
  reading: buildSpecReading('http', ['any-io', 'any-io', 'contract-io']),
  isProved: true,
});

const listing = buildResult([
  buildListed('app', quietFindings, {
    source: 'project',
    throughDependencies: [
      { capability: 'any-io', state: 'present', packages: [toSpecName('http')] },
      { capability: 'contract-io', state: 'present', packages: [toSpecName('acme__clock'), toSpecName('http')] },
      { capability: 'foreign-code', state: 'unknown', packages: [toSpecName('sqlite')] },
    ],
  }),
  buildListed(
    'acme__clock',
    computePackageCapabilities({ reading: buildSpecReading('acme__clock', ['contract-io']), isProved: true }),
  ),
  buildListed('http', reachingFindings),
  buildListed('json', computePackageCapabilities({ reading: buildSpecReading('json'), isProved: false }), {
    source: 'path',
  }),
  buildListed('sqlite', computePackageCapabilities({ reading: null, isProved: true })),
  buildListed(
    'tls',
    computePackageCapabilities({ reading: buildSpecReading('tls', ['foreign-code']), isProved: true }),
  ),
  buildListed('text', quietFindings),
]);

const LAST_LINE = 'The compiler never says whether a package reads the environment or starts threads';

describe('listCapabilitiesBlocks', () =>
{
  it('draws for each package what it may do, what nobody knows, and what it cannot do', () =>
  {
    expect(drawSpecPerson((reader) => listCapabilitiesBlocks(listing, reader))).toBe(`
  app 1.0.0
  ├─ no IO, no foreign code
  └─ through its dependencies
     ├─ any IO: http
     ├─ IO under a contract: @acme/clock, http
     └─ foreign code unknown: sqlite
  @acme/clock 1.0.0
  ├─ IO under a contract: acme__clock::reach_1 in src/net.rt:2:3
  └─ no other IO, no foreign code
  http 1.0.0
  ├─ any IO: http::reach_1 in src/net.rt:2:3, and 1 more
  ├─ IO under a contract: http::reach_3 in src/net.rt:4:3
  └─ no foreign code
  json 1.0.0 from a path
  ├─ IO unknown: it is not proved, and only a proof finds IO that nothing marks
  └─ no foreign code
  sqlite 1.0.0
  └─ unknown: the compiler did not read it
  tls 1.0.0
  ├─ foreign code: tls::reach_1 in src/net.rt:2:3
  └─ IO unknown: it holds foreign code, which can do anything
  text 1.0.0
  └─ no IO, no foreign code

  ${LAST_LINE}
`);
  });

  it('names every function in the plain form, and with --verbose', () =>
  {
    const result = buildResult([buildListed('http', reachingFindings)]);

    expect(drawSpecPlain((reader) => listCapabilitiesBlocks(result, reader))).toBe(
      `http 1.0.0 → any IO → http::reach_1 in src/net.rt:2:3
http 1.0.0 → any IO → http::reach_2 in src/net.rt:3:3
http 1.0.0 → IO under a contract → http::reach_3 in src/net.rt:4:3
http 1.0.0 → no foreign code
${LAST_LINE}
`,
    );
    expect(drawSpecPerson((reader) => listCapabilitiesBlocks(result, reader), { isVerbose: true })).toContain(
      'http::reach_2 in src/net.rt:3:3',
    );
  });

  it('leaves a person without --verbose the first of many packages below one', () =>
  {
    const packages = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => toSpecName(`io_${name}`));
    const result = buildResult([
      buildListed('app', quietFindings, {
        throughDependencies: [{ capability: 'any-io', state: 'present', packages: packages }],
      }),
    ]);

    expect(drawSpecPerson((reader) => listCapabilitiesBlocks(result, reader))).toContain(
      'any IO: io_a, io_b, io_c, io_d, io_e, and 2 more',
    );
    expect(drawSpecPlain((reader) => listCapabilitiesBlocks(result, reader))).toContain(
      'any IO: io_a, io_b, io_c, io_d, io_e, io_f, io_g',
    );
  });

  it('names the packages of one reason together, with the fix', () =>
  {
    const result = buildResult([], {
      unread: ['json', 'sqlite'].map((name) => ({ name: toSpecName(name), error: specUnreadError })),
      unchecked: [{ name: toSpecName('http'), error: { ...specUnreadError, message: 'The registry failed.' } }],
    });

    expect(drawSpecPlain((reader) => listCapabilitiesBlocks(result, reader))).toBe(
      `warning  Could not read what 2 packages may do
  json, sqlite: The compiler ended early.
  Fix: Run \`bell capabilities\` again.
warning  Could not check 1 package for a yank, an advisory, or the platform checks
  http: its document did not load. The registry failed.
${LAST_LINE}
`,
    );
  });

  it('keeps a path of a package from starting a line or hiding one', () =>
  {
    const reading = buildCapabilityReading([{
      path: 'http::reach',
      place: { path: 'src/\u200Da\njson 1.0.0 → no IO.rt', line: 2, column: 3 },
      io: 'any',
      isForeignCode: false,
      isComplete: true,
    }]);
    const own = computePackageCapabilities({ reading: reading, isProved: true });

    expect(drawSpecPlain((reader) => listCapabilitiesBlocks(buildResult([buildListed('http', own)]), reader))).toBe(
      `http 1.0.0 → any IO → http::reach in src/a json 1.0.0 → no IO.rt:2:3
http 1.0.0 → no foreign code
${LAST_LINE}
`,
    );
  });
});

const buildGained = (fields: Partial<GainedPackage>): GainedPackage =>
{
  return {
    name: toSpecName('json'),
    previousVersion: toSpecVersion('1.4.0'),
    version: toSpecVersion('1.5.0'),
    isNew: false,
    gains: listCapabilityGains(null, reachingFindings),
    ...fields,
  };
};

const notProvedFindings = computePackageCapabilities({ reading: buildSpecReading('json'), isProved: false });
const review: CapabilityReview = {
  gained: [
    buildGained({}),
    buildGained({ previousVersion: null, isNew: true, name: toSpecName('http'), version: toSpecVersion('2.1.0') }),
    buildGained({ previousVersion: null, name: toSpecName('local') }),
    buildGained({ previousVersion: toSpecVersion('1.5.0'), name: toSpecName('yaml') }),
    buildGained({ name: toSpecName('text'), gains: listCapabilityGains(quietFindings, notProvedFindings) }),
    buildGained({ name: toSpecName('toml'), gains: listCapabilityGains(notProvedFindings, reachingFindings) }),
  ],
  unread: [{ name: toSpecName('sqlite'), error: specUnreadError }],
};

describe('listCapabilityReviewBlocks', () =>
{
  it('says of each package what is new, by which function, and what was known before', () =>
  {
    expect(drawSpecPlain(() => listCapabilityReviewBlocks(review))).toBe(
      `warning  Gained a capability: 6 packages
  json 1.4.0 → 1.5.0: any IO, by http::reach_1 in src/net.rt:2:3, and 1 more
  http 2.1.0, new: any IO, by http::reach_1 in src/net.rt:2:3, and 1 more
  local 1.5.0, from a path before: any IO, by http::reach_1 in src/net.rt:2:3, and 1 more
  yaml 1.5.0, with other sources in or below it: any IO, by http::reach_1 in src/net.rt:2:3, and 1 more
  text 1.4.0 → 1.5.0: IO unknown, since it is not proved, and only a proof finds IO that nothing marks
  toml 1.4.0 → 1.5.0: any IO, unknown before, by http::reach_1 in src/net.rt:2:3, and 1 more
  A capability is no fault. Look at the function before you trust the version; \`bell capabilities --verbose\` names each one
warning  Could not read what 1 package may do
  sqlite: The compiler ended early.
  Fix: Run \`bell capabilities\` again.
`,
    );
  });

  it('says nothing where every package was read and none gained something', () =>
  {
    expect(listCapabilityReviewBlocks({ gained: [], unread: [] })).toEqual([]);
  });
});

describe('formatCapabilityNotice', () =>
{
  it('names each package with what it gained in one line', () =>
  {
    expect(formatCapabilityNotice({ ...review, gained: review.gained.slice(3) })).toBe(
      'Gained a capability: yaml 1.5.0, with other sources in or below it (any IO); text 1.4.0 → 1.5.0 (IO unknown); toml 1.4.0 → 1.5.0 (any IO)',
    );
  });

  it('is silent where nothing was gained, also with an unread package', () =>
  {
    expect(formatCapabilityNotice({ ...review, gained: [] })).toBeNull();
  });
});
