import type { ListedProofKit } from '@rattlebell/contract/toolchains';

import { compilerDistributions } from '@rattlebell/contract/compilers';
import { buildGithubRepositoryUrl } from '@rattlebell/contract/site';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

const RATTLE_REPOSITORY_URL = buildGithubRepositoryUrl(compilerDistributions.anthropic.repository);

export const buildReleaseTitle = (kit: ListedProofKit): string =>
{
  return `Proof kit of Rattle ${kit.rattle} for ${kit.target}`;
};

export const buildReleaseBody = (kit: ListedProofKit): string =>
{
  return `The proof kit of rattlebell for one toolchain of Rattle. \`bell toolchain install --proof-kit\` installs it and checks its SHA-256 and its size by itself, so nobody has to download it by hand.

- Commit of Rattle: [\`${kit.rattle}\`](${RATTLE_REPOSITORY_URL}/tree/${kit.rattle})
- Target: \`${kit.target}\`
- SHA-256: \`${integrityToHexDigest(kit.proofKitIntegrity)}\`
- Size: ${kit.sizeBytes} bytes

## License

Rattle is licensed under the Apache License 2.0; the archive holds its \`LICENSE\` and its \`NOTICE\`. Parts of other projects in the archive stand under their own licenses, which the [NOTICE of Rattle](${RATTLE_REPOSITORY_URL}/blob/${kit.rattle}/NOTICE) names.
`;
};
