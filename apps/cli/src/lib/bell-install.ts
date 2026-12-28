import { RELEASES_URL } from '@rattlebell/contract/site';

// How the running copy of bell was installed.
export type BellInstall = {
  // Stands behind the version; null where the place shows no install bell knows.
  description: string | null;
  // The sentence the notice ends with.
  updateText: string;
};

type KnownInstall = {
  // Matches the file URL of a copy in an install of this kind alone.
  fileUrlExpression: RegExp;
  install: BellInstall;
};

const NPM_UPDATE_TEXT = 'Update with: npm install --global rattlebell';

// The formula of Homebrew installs through npm too, so its folder decides before the ones of the package managers.
const knownInstalls: KnownInstall[] = [
  {
    fileUrlExpression: /\/Cellar\/rattlebell\//u,
    install: { description: 'installed with Homebrew', updateText: 'Update with: brew upgrade rattlebell' },
  },
  // The folder apps/cli/install.sh unpacks the package into.
  {
    fileUrlExpression: /\/cli\/rattlebell-[^/]+\/dist\/bell\.mjs$/u,
    install: {
      description: 'installed with the install script',
      updateText: 'Update with: curl -fsSL https://rattlebell.com/install | sh',
    },
  },
  {
    fileUrlExpression: /\/node_modules\/\.pnpm\//u,
    install: { description: 'installed with pnpm', updateText: 'Update with: pnpm add --global rattlebell' },
  },
  {
    fileUrlExpression: /\/install\/global\/node_modules\//u,
    install: { description: 'installed with bun', updateText: 'Update with: bun add --global rattlebell' },
  },
  // The global folder of npm: lib/node_modules of its prefix, and %APPDATA%\npm\node_modules on Windows.
  {
    fileUrlExpression: /\/(?:lib|npm)\/node_modules\/rattlebell\/dist\/bell\.mjs$/u,
    install: { description: 'installed with npm', updateText: NPM_UPDATE_TEXT },
  },
];

// The npm package in a place of its own, such as a checkout or the global folder of Yarn.
export const unknownPackageInstall: BellInstall = { description: null, updateText: NPM_UPDATE_TEXT };

export const standaloneInstall: BellInstall = {
  description: 'standalone binary',
  updateText: `Download it from ${RELEASES_URL}/latest`,
};

export const findBellInstall = (params: {
  // The file URL of the copy that runs: the bundle of the npm package, or the executable of the binary.
  fileUrl: string;
  // The install of a copy whose place no entry of the table matches.
  otherwise: BellInstall;
}): BellInstall =>
{
  const known = knownInstalls.find((candidate) => candidate.fileUrlExpression.test(params.fileUrl));

  return known?.install ?? params.otherwise;
};
