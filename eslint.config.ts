import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

type ImportPattern =
  | { group: string[]; message: string; }
  | { regex: string; message: string; };

type ImportPath = {
  name: string;
  allowImportNames: string[];
  message: string;
};

const WORKSPACE_PACKAGES = [
  '@rattlebell/contract',
  '@rattlebell/archive',
  '@rattlebell/child-process',
  '@rattlebell/release',
  '@rattlebell/docs',
  '@rattlebell/checker',
  'rattlebell',
];

const forbidWorkspacePackagesExcept = (allowed: string[], part: string): ImportPattern =>
{
  const forbidden = WORKSPACE_PACKAGES.filter((name) => !allowed.includes(name));

  return {
    group: forbidden.flatMap((name) => [name, `${name}/**`]),
    message: `${part} imports of the workspace only: ${allowed.join(', ') || 'nothing'}.`,
  };
};

const escapePackagePattern: ImportPattern = {
  regex: '^(\\.\\./){2,}(apps|packages)/',
  message: 'Another part of the workspace is imported by its package name, never by a relative path.',
};

const nodePattern: ImportPattern = {
  group: ['node:*'],
  message: 'This file is pure: it imports nothing of node:.',
};

type NodeImports = {
  moduleName: `node:${string}`;
  importNames: string[];
};

// A pure file that names the deterministic builtins of one module of node: it needs imports those and nothing else of
// node:. The last entry of the group refuses the subpaths of that module, such as node:util/types, which the entry
// before it lets through with the module.
const buildNodeModuleOnlyPattern = (nodeImports: NodeImports): ImportPattern =>
{
  return {
    group: ['node:*', `!${nodeImports.moduleName}`, `${nodeImports.moduleName}/**`],
    message:
      `This file is pure: it imports of node: only the names of ${nodeImports.moduleName} its entry in pureFiles lists.`,
  };
};

const buildNodeModulePath = (nodeImports: NodeImports): ImportPath =>
{
  return {
    name: nodeImports.moduleName,
    allowImportNames: nodeImports.importNames,
    message: `This file is pure: it imports of ${nodeImports.moduleName} only ${nodeImports.importNames.join(', ')}.`,
  };
};

const terminalFolderPattern: ImportPattern = {
  regex: '^\\.\\.?/(\\.\\./)*terminal/',
  message:
    'A command reports events and returns data; the folder terminal alone renders them, and main.ts alone calls it.',
};

// A file that stands beside a folder imports of it only its surface files.
const forbidPastSurface = (params: {
  folderExpression: string;
  surfaceFiles: string[];
  message: string;
}): ImportPattern =>
{
  const surfaceExpression = params.surfaceFiles.map((fileName) => `${fileName.replaceAll('.', '\\.')}$`).join('|');

  return {
    regex: `^\\./${params.folderExpression}/(?!${surfaceExpression})`,
    message: params.message,
  };
};

const terminalEntryPattern = forbidPastSurface({
  folderExpression: 'terminal',
  surfaceFiles: ['index.ts', 'process-terminal.ts'],
  message: 'main.ts imports of the folder terminal only index.ts and process-terminal.ts.',
});

const contractPatterns = [escapePackagePattern, forbidWorkspacePackagesExcept([], 'packages/contract'), nodePattern];
const archivePatterns = [
  escapePackagePattern,
  forbidWorkspacePackagesExcept(['@rattlebell/contract'], 'packages/archive'),
];
const childProcessPatterns = [escapePackagePattern, forbidWorkspacePackagesExcept([], 'packages/child-process')];
const releasePatterns = [
  escapePackagePattern,
  forbidWorkspacePackagesExcept(['@rattlebell/contract'], 'packages/release'),
];
const docsPatterns = [escapePackagePattern, forbidWorkspacePackagesExcept([], 'docs')];
const cliPatterns = [
  escapePackagePattern,
  forbidWorkspacePackagesExcept(
    ['@rattlebell/contract', '@rattlebell/archive', '@rattlebell/child-process', '@rattlebell/release'],
    'apps/cli',
  ),
];
const checkerPatterns = [
  escapePackagePattern,
  forbidWorkspacePackagesExcept(
    ['@rattlebell/contract', '@rattlebell/child-process', '@rattlebell/release'],
    'apps/checker',
  ),
];
const cliSourcePatterns = [...cliPatterns, terminalFolderPattern];

const restrictImports = (
  files: string[],
  patterns: ImportPattern[],
  options: { paths?: ImportPath[]; ignores?: string[]; } = {},
): { files: string[]; ignores: string[]; rules: Record<string, unknown>; } =>
{
  return {
    files: files,
    ignores: options.ignores ?? [],
    rules: { 'no-restricted-imports': ['error', { paths: options.paths ?? [], patterns: patterns }] },
  };
};

const pureFiles: { file: string; patterns: ImportPattern[]; nodeImports?: NodeImports; }[] = [
  { file: 'packages/archive/src/rules.ts', patterns: archivePatterns },
  { file: 'packages/archive/src/toolchain-rules.ts', patterns: archivePatterns },
  { file: 'packages/archive/src/proof-kit-rules.ts', patterns: archivePatterns },
  { file: 'packages/release/src/release-tag.ts', patterns: releasePatterns },
  { file: 'packages/release/src/third-party-notices.ts', patterns: releasePatterns },
  { file: 'apps/cli/src/resolve/**', patterns: cliSourcePatterns },
  { file: 'apps/cli/release/npm-release-tag.ts', patterns: cliPatterns },
  { file: 'apps/checker/src/check-project.ts', patterns: checkerPatterns },
  { file: 'apps/checker/src/check-answer.ts', patterns: checkerPatterns },
  { file: 'apps/checker/src/check-deadline.ts', patterns: checkerPatterns },
  { file: 'apps/checker/src/passwd-entry.ts', patterns: checkerPatterns },
  { file: 'apps/cli/src/terminal/animations.ts', patterns: cliSourcePatterns },
  { file: 'apps/cli/src/toolchain/host.ts', patterns: cliSourcePatterns },
  { file: 'apps/cli/src/toolchain/container.ts', patterns: cliSourcePatterns },
  {
    file: 'apps/cli/src/terminal/frame.ts',
    patterns: cliSourcePatterns,
    // Called with validateStream false, styleText formats a text and reads no stream and no environment; the syntax
    // rule of the pure files holds that option.
    nodeImports: { moduleName: 'node:util', importNames: ['styleText'] },
  },
];

const terminalWriteMessage =
  'terminal/process-terminal.ts alone writes to the terminal: a command reports an event and returns data.';

const clockMessage = 'This file is pure: the caller reads the clock and passes the time in.';
const randomMessage = 'This file is pure: the caller draws the random value and passes it in.';
const styleTextMessage =
  'This file is pure: it calls styleText with the options { validateStream: false } alone, so that styleText reads no stream and no environment.';

export default defineConfig(
  {
    ignores: ['**/dist/**'],
  },
  {
    files: ['**/*.{ts,tsx,mts}'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ['*.ts'],
          defaultProject: 'tsconfig.base.json',
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  restrictImports(['**/*.{ts,tsx,mts}'], [escapePackagePattern]),
  restrictImports(['packages/contract/**'], contractPatterns),
  restrictImports(['packages/archive/**'], archivePatterns),
  restrictImports(['packages/child-process/**'], childProcessPatterns),
  restrictImports(['packages/release/**'], releasePatterns),
  restrictImports(['docs/**'], docsPatterns),
  restrictImports(['apps/cli/**'], cliPatterns),
  restrictImports(['apps/checker/**'], checkerPatterns),
  // main.ts calls the folder terminal through its entry, and the fakes of the specs stand in for its parts.
  restrictImports(['apps/cli/src/**'], cliSourcePatterns, {
    ignores: ['apps/cli/src/main.ts', 'apps/cli/src/testing/**'],
  }),
  restrictImports(['apps/cli/src/main.ts'], [...cliPatterns, terminalEntryPattern]),
  {
    files: ['apps/cli/src/**'],
    ignores: ['apps/cli/src/**/*.spec.ts', 'apps/cli/src/testing/**', 'apps/cli/src/terminal/process-terminal.ts'],
    rules: {
      'no-console': 'error',
      'no-restricted-properties': [
        'error',
        { object: 'process', property: 'stdout', message: terminalWriteMessage },
        { object: 'process', property: 'stderr', message: terminalWriteMessage },
      ],
    },
  },
  // The checker logs each event as one JSON line to stdout, which a console call would format as it sees fit.
  {
    files: ['apps/checker/src/**'],
    ignores: ['apps/checker/src/**/*.spec.ts'],
    rules: {
      'no-console': 'error',
    },
  },
  ...pureFiles.map((pureFile) =>
  {
    if (pureFile.nodeImports === undefined)
    {
      return restrictImports([pureFile.file], [...pureFile.patterns, nodePattern]);
    }

    return restrictImports(
      [pureFile.file],
      [...pureFile.patterns, buildNodeModuleOnlyPattern(pureFile.nodeImports)],
      { paths: [buildNodeModulePath(pureFile.nodeImports)] },
    );
  }),
  {
    files: pureFiles.map((pureFile) => pureFile.file),
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: clockMessage,
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: clockMessage,
        },
        {
          selector: "MemberExpression[object.name='performance'][property.name='now']",
          message: clockMessage,
        },
        {
          selector: "MemberExpression[object.name='Math'][property.name='random']",
          message: randomMessage,
        },
        {
          selector:
            "CallExpression[callee.name='styleText']:not([arguments.2.properties.length=1][arguments.2.properties.0.key.name='validateStream'][arguments.2.properties.0.value.value=false])",
          message: styleTextMessage,
        },
        {
          selector: "ImportSpecifier[imported.name='styleText'][local.name!='styleText']",
          message:
            'This file is pure: it imports styleText under its own name, so that the rule of its calls finds each.',
        },
      ],
    },
  },
);
