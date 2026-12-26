import type { CompilerArchiveKind } from '@rattlebell/contract/listed-toolchains';

import type { ProofKitRelease } from './release-plan.ts';

import { compilerDistributions, formatCompilerText } from '@rattlebell/contract/compilers';
import { buildCompilerProofKitReleaseAssetName } from '@rattlebell/contract/registry-layout';
import { buildGithubRepositoryUrl } from '@rattlebell/contract/site';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

const archiveContentTexts: Record<CompilerArchiveKind, string> = {
  'build': 'the build archive, everything of that archive but the folder `prove/`',
  'proof-kit': 'the proof kit, the folder `prove/` of that archive',
};

export const buildReleaseTitle = (release: ProofKitRelease): string =>
{
  const compiler = release.toolchain.compiler;

  return `Proof kit of ${formatCompilerText(compiler)} for ${compiler.target}`;
};

export const buildReleaseBody = (release: ProofKitRelease): string =>
{
  const { compiler, upstreamArchive } = release.toolchain;
  const repositoryUrl = buildGithubRepositoryUrl(compilerDistributions[compiler.distribution].repository);
  const assetLines = release.archives.map((archive) =>
  {
    const name = buildCompilerProofKitReleaseAssetName(archive);
    const digest = integrityToHexDigest(archive.integrity);

    return `- \`${name}\`: ${archiveContentTexts[archive.kind]}; ${archive.sizeBytes} bytes, SHA-256 \`${digest}\``;
  });

  return `The proof kit of one compiler of Rattle and the build archive beside it, both packed by rattlebell from one archive of the release of that compiler.

- Compiler: ${formatCompilerText(compiler)}
- Commit of Rattle: [\`${compiler.commit}\`](${repositoryUrl}/tree/${compiler.commit})
- Target: \`${compiler.target}\`
- Archive of the release: <${upstreamArchive.url}>, SHA-256 \`${integrityToHexDigest(upstreamArchive.integrity)}\`

## Assets

${assetLines.join('\n')}

Both unpacked into one folder give the content of the archive of the release again.

## License

Rattle is licensed under the Apache License 2.0. Both archives also hold parts of other projects, which stand under their own licenses; these ask that their texts and notices go with each copy. The texts stand in the folder \`licenses/\` of the build archive, and some of them beside their files in \`prove/\` of the proof kit. Whoever passes the proof kit on passes these texts and notices on with it.
`;
};
