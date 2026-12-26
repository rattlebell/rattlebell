import {
  buildSpecFoundationCompiler,
  SPEC_FOUNDATION_COMMIT,
  SPEC_FOUNDATION_VERSION,
} from '@rattlebell/contract/compilers.fixtures';
import {
  buildSpecImportedToolchain,
  SPEC_BUILD_ARCHIVE,
  SPEC_PROOF_KIT_ARCHIVE,
} from '@rattlebell/contract/listed-toolchains.fixtures';
import { integrityToHexDigest } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { getSpecRelease } from './release-plan.fixtures.ts';
import { buildReleaseBody, buildReleaseTitle } from './release-text.ts';

const toolchain = buildSpecImportedToolchain({
  compiler: buildSpecFoundationCompiler(),
  importedAt: '2026-12-21T09:00:00.000Z',
  proofKit: SPEC_PROOF_KIT_ARCHIVE,
});
const release = getSpecRelease(toolchain);
const buildDigest = integrityToHexDigest(SPEC_BUILD_ARCHIVE.integrity);
const proofKitDigest = integrityToHexDigest(SPEC_PROOF_KIT_ARCHIVE.integrity);
const upstreamDigest = integrityToHexDigest(toolchain.upstreamArchive.integrity);

describe('buildReleaseTitle', () =>
{
  it('names the compiler and its target', () =>
  {
    expect(buildReleaseTitle(release)).toBe(
      `Proof kit of Rattle Foundation ${SPEC_FOUNDATION_VERSION} for x86_64-linux`,
    );
  });
});

describe('buildReleaseBody', () =>
{
  it.each([
    { case: 'the compiler', text: `Rattle Foundation ${SPEC_FOUNDATION_VERSION}` },
    {
      case: 'the commit with its link',
      text:
        `[\`${SPEC_FOUNDATION_COMMIT}\`](https://github.com/rattle-foundation/rattle/tree/${SPEC_FOUNDATION_COMMIT})`,
    },
    { case: 'the target', text: '`x86_64-linux`' },
    {
      case: 'the archive of the release with its SHA-256',
      text: `<${toolchain.upstreamArchive.url}>, SHA-256 \`${upstreamDigest}\``,
    },
    { case: 'the build archive', text: `\`build-${buildDigest}.tar.zst\`: the build archive` },
    { case: 'the size and the SHA-256 of the build archive', text: `90000000 bytes, SHA-256 \`${buildDigest}\`` },
    { case: 'the proof kit', text: `\`proof-kit-${proofKitDigest}.tar.zst\`: the proof kit, the folder \`prove/\`` },
    { case: 'the size and the SHA-256 of the proof kit', text: `200000000 bytes, SHA-256 \`${proofKitDigest}\`` },
    { case: 'the license of Rattle', text: 'Apache License 2.0' },
    { case: 'the files that license asks for', text: 'the files `LICENSE` and `NOTICE`, go with each copy' },
    { case: 'the folder of every license', text: '`licenses/` of the build archive holds all of these files' },
    { case: 'what the proof kit lacks', text: 'neither `LICENSE` nor `NOTICE` of Rattle' },
  ])('names $case', (testCase) =>
  {
    expect(buildReleaseBody(release)).toContain(testCase.text);
  });
});
