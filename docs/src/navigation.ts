export type DocNavigationGroup = {
  title: string;
  slugs: string[];
};

// The one order of the docs: the sidebar, the index, prev and next, llms.txt, and the agent skill read it.
export const docNavigation: DocNavigationGroup[] = [
  {
    title: 'Start',
    slugs: [
      'getting-started',
      'rattle-basics',
      'starting-a-project',
      'install-the-cli',
      'windows',
      'from-cargo',
      'moving-to-rattlebell',
      'published-programs',
      'security',
      'platform-checks',
      'platform-checker',
    ],
  },
  {
    title: 'Projects',
    slugs: [
      'manifest',
      'vscode',
      'dependencies',
      'lockfile',
      'installing',
      'capabilities',
      'comparing-contracts',
      'finding-a-broken-update',
      'building',
      'running',
      'testing',
      'checking',
      'proving',
      'mutating',
      'contract-strength',
      'formatting',
      'linting',
      'documenting',
      'mcp',
      'toolchains',
      'offline',
    ],
  },
  {
    title: 'Registry',
    slugs: [
      'package-names',
      'finding-packages',
      'package-scores',
      'downloads',
      'logging-in',
      'publishing',
      'unpublishing',
      'deprecating',
      'advisories',
      'ci',
      'trusted-publishing',
      'cargo-index',
      'contracts-document',
    ],
  },
  { title: 'Reference', slugs: ['commands', 'environment-variables', 'errors', 'json-output'] },
];
