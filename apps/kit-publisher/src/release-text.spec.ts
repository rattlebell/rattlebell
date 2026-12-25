import { integrityToHexDigest } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { buildSpecKit } from './listed-kits.fixtures.ts';
import { buildReleaseBody, buildReleaseTitle } from './release-text.ts';

const kit = buildSpecKit('a', Buffer.from('the kit'));
const rattle = 'a'.repeat(40);

describe('buildReleaseTitle', () =>
{
  it('names the commit and the target of the toolchain', () =>
  {
    expect(buildReleaseTitle(kit)).toBe(`Proof kit of Rattle ${rattle} for x86_64-linux`);
  });
});

describe('buildReleaseBody', () =>
{
  it.each([
    { case: 'the commit with its link', text: `[\`${rattle}\`](https://github.com/anthropics/rattle/tree/${rattle})` },
    { case: 'the target', text: '`x86_64-linux`' },
    { case: 'the SHA-256 in hex', text: `\`${integrityToHexDigest(kit.proofKitIntegrity)}\`` },
    { case: 'the size', text: '7 bytes' },
    { case: 'the command that installs it', text: '`bell toolchain install --proof-kit`' },
    { case: 'the license of Rattle', text: 'Apache License 2.0' },
    {
      case: 'the NOTICE at the commit',
      text: `[NOTICE of Rattle](https://github.com/anthropics/rattle/blob/${rattle}/NOTICE)`,
    },
  ])('names $case', (testCase) =>
  {
    expect(buildReleaseBody(kit)).toContain(testCase.text);
  });
});
