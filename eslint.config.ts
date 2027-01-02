import { defineConfig, includeIgnoreFile } from 'eslint/config';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import tseslint from 'typescript-eslint';

type ImportPattern =
  // With importNames, it refuses these names of the module alone.
  | { group: string[]; message: string; importNames?: string[]; }
  | { regex: string; message: string; allowTypeImports?: boolean; };

type ImportPath = {
  name: string;
  allowImportNames: string[];
  message: string;
};

type PackageManifest = {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

type WorkspacePart = {
  folder: string;
  name: string;
  // The other parts of the workspace its files may import.
  allowed: string[];
  // Those its specs and fixtures may import.
  allowedInSpecs: string[];
};

const loadWorkspaceParts = (): WorkspacePart[] =>
{
  const manifests = globSync('{apps/*,packages/*,docs}/package.json', { cwd: import.meta.dirname })
    .toSorted()
    .map((manifestFile) =>
    {
      const manifestPath = path.join(import.meta.dirname, manifestFile);
      // JSON.parse returns any; each package.json of the workspace carries a name and its dependency maps.
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as PackageManifest;

      return { folder: path.dirname(manifestFile), manifest: manifest };
    });
  const names = manifests.map((entry) => entry.manifest.name);
  const listWorkspaceNames = (dependencies: Record<string, string>): string[] =>
  {
    return Object.keys(dependencies).filter((dependency) => names.includes(dependency));
  };

  return manifests.map(({ folder, manifest }) =>
  {
    const allowedInSpecs = listWorkspaceNames({ ...manifest.dependencies, ...manifest.devDependencies });
    // An app and the docs are bundled from their devDependencies; those of a package serve its specs and fixtures alone.
    const allowed = folder.startsWith('packages/') ? listWorkspaceNames(manifest.dependencies ?? {}) : allowedInSpecs;

    return { folder: folder, name: manifest.name, allowed: allowed, allowedInSpecs: allowedInSpecs };
  });
};

const workspaceParts = loadWorkspaceParts();

const workspacePackageNames = workspaceParts.map((part) => part.name);

const forbidWorkspacePackagesExcept = (allowed: string[], part: string): ImportPattern =>
{
  const forbidden = workspacePackageNames.filter((name) => !allowed.includes(name));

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

// The interface to a proof system knows none, so it imports neither the adapter that stands beside it in its package nor
// what the package depends on for the adapter.
const proofSystemPortPatterns: ImportPattern[] = [
  { regex: '^\\.', message: 'The interface to a proof system imports no file of its package: an adapter imports it.' },
  forbidWorkspacePackagesExcept(['@rattlebell/contract'], 'packages/proof-system/src/proof-system.ts'),
];

const fileNameListFormat = new Intl.ListFormat('en');

// Of one place, a file imports only some files.
const forbidAllBut = (params: {
  // How every import of the place starts.
  placeExpression: string;
  // Behind that start.
  allowedImports: string[];
  // Who may import them alone, up to the word only.
  messageLead: string;
}): ImportPattern =>
{
  const allowedExpression = params.allowedImports.map((file) => file.replaceAll('.', '\\.')).join('|');

  return {
    regex: `^${params.placeExpression}(?!(?:${allowedExpression})$)`,
    message: `${params.messageLead} ${fileNameListFormat.format(params.allowedImports)}.`,
  };
};

const PROOF_SYSTEM_SOURCE_FOLDER = 'packages/proof-system/src';

// The neutral files that another one may import, beside the interface: the names of the folders of a package and the
// graph of crates.
const sharedNeutralFiles = ['source-folders.ts', 'crate/graph.ts'];

// What makes a project out of packages, or a document out of an answer, serves every proof system, so it knows no
// adapter. The same holds for the files it may import, which would otherwise lead to one.
const proofSystemNeutralFiles = [...sharedNeutralFiles, 'proof-project.ts', 'contracts-document.ts'];

// The file and the paths are relative to the src folder of packages/proof-system.
const buildProofSystemNeutralPatterns = (file: string): ImportPattern[] =>
{
  const allowedImports = ['proof-system.ts', ...sharedNeutralFiles]
    .filter((allowedFile) => allowedFile !== file)
    .map((allowedFile) => path.posix.relative(path.posix.dirname(file), allowedFile))
    .map((relativePath) => relativePath.startsWith('.') ? relativePath : `./${relativePath}`);

  return [
    forbidAllBut({
      placeExpression: '(?=\\.)',
      allowedImports: allowedImports,
      messageLead: 'This file serves every proof system: it imports of its package only',
    }),
    forbidWorkspacePackagesExcept(['@rattlebell/contract'], 'A file of packages/proof-system that knows no adapter'),
  ];
};

// The workflow Pull request title runs its script on a checkout without an install, so the script loads
// ./pull-request-title.ts alone, and that module imports nothing.
const installFreeTitleCheckPattern: ImportPattern = {
  regex: '^(?!\\./pull-request-title\\.ts$)',
  message:
    'The check of a pull request title runs without an install: its script imports ./pull-request-title.ts alone, and that module imports nothing.',
};

// The workflow Publish CLI prints the release notes on a checkout without an install, after npm holds the version.
const installFreeReleaseNotesPattern: ImportPattern = {
  regex: '^(?!\\./|node:)',
  message:
    'The release notes are printed without an install: this file imports only files of its folder and modules of Node.js.',
};

const terminalFolderPattern: ImportPattern = {
  regex: '^\\.\\.?/(\\.\\./)*terminal/',
  message:
    'A command reports events and returns data; the folder terminal alone renders them, and of apps/cli/src, bell.ts and main.ts alone call it.',
};

const terminalEntryPattern = forbidAllBut({
  placeExpression: '\\./terminal/',
  allowedImports: ['index.ts', 'process-terminal.ts'],
  messageLead: 'bell.ts and main.ts import of the folder terminal only',
});

const terminalPicturePattern = forbidAllBut({
  placeExpression: '(\\.\\./)+src/terminal/',
  allowedImports: ['index.ts', 'process-terminal.ts', 'colors.ts', 'terminal-controls.ts'],
  messageLead: 'The terminal picture imports of src/terminal only',
});

// The entry of the bundle, which says on the terminal that it does not run on this Node.js, and the program it loads.
const terminalCallerFiles = ['apps/cli/src/bell.ts', 'apps/cli/src/main.ts'];

const partPatterns = (part: WorkspacePart): ImportPattern[] =>
{
  return [escapePackagePattern, forbidWorkspacePackagesExcept(part.allowed, part.folder)];
};

const getPartPatterns = (file: string): ImportPattern[] =>
{
  const part = workspaceParts.find((candidate) => file.startsWith(`${candidate.folder}/`));

  if (part === undefined)
  {
    throw new Error(`No folder of a package.json of the workspace holds ${file}.`);
  }

  return partPatterns(part);
};

const dockerUserPattern: ImportPattern = {
  regex: '^\\.\\./(?!\\.\\./)',
  message: 'The folder toolchain/docker knows of Docker alone, so it imports of the files beside it only types.',
  allowTypeImports: true,
};

type HeldImport = {
  // The files of apps/cli/src that may import it, each entry with its spec. An entry starts with the folder of its files,
  // by which they take the patterns of that folder too.
  holderFiles: string[];
  pattern: ImportPattern;
};

const heldImports: HeldImport[] = [
  {
    holderFiles: ['apps/cli/src/toolchain/proof-system{,.spec}.ts'],
    pattern: {
      group: ['@rattlebell/proof-system/cargo-rattle', '@rattlebell/proof-system/rattle-project'],
      message:
        'In apps/cli, toolchain/proof-system.ts alone knows which proof system stands behind the interface; every other file takes a ProofSystem.',
    },
  },
  {
    holderFiles: ['apps/cli/src/commands/mcp/serve{,.spec}.ts'],
    pattern: {
      regex: '^@modelcontextprotocol/server(/|$)|/mcp/serve\\.ts$|^\\./serve\\.ts$',
      message:
        'The SDK of MCP costs every start of bell that loads it: commands/mcp/serve.ts alone imports it, and commands/mcp.ts loads that file by import(). Any other file takes only types of the two.',
      allowTypeImports: true,
    },
  },
  {
    holderFiles: [
      'apps/cli/src/private-packages/registry-reading{,.spec}.ts',
      // Its type offers no call that reads a package.
      'apps/cli/src/private-packages/token-client{,.spec}.ts',
    ],
    pattern: {
      group: ['@rattlebell/contract/client'],
      importNames: ['createRegistryClient'],
      message:
        'A client built beside registryReading asks the public routes for a private package: take context.registry, open one with context.registryReading.openClient, or take openTokenClient of private-packages/token-client.ts for a call that carries another token and reads no package.',
    },
  },
];

const toolchainUserPattern: ImportPattern = {
  regex: '^(\\.\\./)+toolchain/',
  message: 'The folder toolchain builds on the folder lib, so lib imports of toolchain only types.',
  allowTypeImports: true,
};

const belowToolchainPattern: ImportPattern = {
  regex: '^(\\.\\./)+toolchain/',
  message: 'The folder toolchain stands above manifest-import, resolve, and scaffold, so these import nothing of it.',
};

const belowCommandsPattern: ImportPattern = {
  regex: '^(\\.\\./)+commands/',
  message:
    'The commands build on the folders lib, manifest-import, private-packages, resolve, scaffold, and toolchain, so these import nothing of commands.',
};

// The specs of the folder take the fakes of testing.
const belowEveryFolderPattern: ImportPattern = {
  regex: '^\\.\\./(?!testing/)',
  message: 'The folder private-packages stands below every other folder of apps/cli/src, so it imports none of them.',
};

// The files of the folder import each other by paths that never name manifest-import, so the expression matches none.
const manifestImportSurfacePattern = forbidAllBut({
  placeExpression: '(\\.\\./)+manifest-import/',
  allowedImports: ['import-manifest.ts', 'import-draft.ts'],
  messageLead: 'The other folders import of the folder manifest-import only',
});

const checkerIsolationPattern: ImportPattern = {
  regex: '^(\\.\\./)+isolation/',
  message: 'The folder isolation holds what the image runs to its promises, so src imports nothing of it.',
};

const editorApiPattern: ImportPattern = {
  regex: '^vscode$',
  message: 'Of apps/vscode/src, the folder editor and extension.ts alone know VS Code.',
};

const editorCorePattern: ImportPattern = {
  regex: '^(\\.\\./)+(registry|editor|extension\\.ts$)',
  message: 'The folder core decides over values, so it imports nothing of the folders registry and editor.',
};

const editorRegistryPattern: ImportPattern = {
  regex: '^(\\.\\./)+(editor|extension\\.ts$)',
  message: 'The folder editor builds on the folder registry, so registry imports nothing of it.',
};

const BELL_COMMAND_FILE = 'apps/vscode/src/core/bell-command.ts';

// What VS Code loads for each JSON file a user opens, before a rattlebell.json is among them.
const editorEntryPattern: ImportPattern = {
  regex:
    '^(?!(?:vscode|\\./core/bell-command\\.ts|\\./editor/manifest-document\\.ts|@rattlebell/contract/manifest-file-name)$)',
  message:
    'The entry of the extension loads no schema: it and what it imports take values only of vscode, core/bell-command.ts, editor/manifest-document.ts, and @rattlebell/contract/manifest-file-name; the rest comes by import() of editor/manifest-features.ts.',
  allowTypeImports: true,
};

type RestrictedFolder = {
  // Ends in a slash.
  path: string;
  patterns: ImportPattern[];
};

// An outer folder stands before the ones in it: a file takes the patterns of each folder it stands in, and the entry of
// the inner folder, the last one for its files, wins.
const restrictedFolders: RestrictedFolder[] = [
  { path: 'apps/checker/src/', patterns: [checkerIsolationPattern] },
  { path: 'apps/cli/src/lib/', patterns: [toolchainUserPattern, belowCommandsPattern] },
  { path: 'apps/cli/src/manifest-import/', patterns: [belowToolchainPattern, belowCommandsPattern] },
  { path: 'apps/cli/src/private-packages/', patterns: [belowEveryFolderPattern] },
  { path: 'apps/cli/src/resolve/', patterns: [belowToolchainPattern, belowCommandsPattern] },
  { path: 'apps/cli/src/scaffold/', patterns: [belowToolchainPattern, belowCommandsPattern] },
  { path: 'apps/cli/src/toolchain/', patterns: [belowCommandsPattern] },
  { path: 'apps/cli/src/toolchain/docker/', patterns: [dockerUserPattern] },
  { path: 'apps/cli/terminal-picture/', patterns: [terminalPicturePattern] },
  { path: 'apps/vscode/src/core/', patterns: [editorApiPattern, editorCorePattern] },
  { path: 'apps/vscode/src/registry/', patterns: [editorApiPattern, editorRegistryPattern] },
];

const getFolderPatterns = (file: string): ImportPattern[] =>
{
  return restrictedFolders.filter((folder) => file.startsWith(folder.path)).flatMap((folder) => folder.patterns);
};

const getFilePatterns = (file: string): ImportPattern[] =>
{
  const patterns = [...getPartPatterns(file), ...getFolderPatterns(file)];

  if (!file.startsWith('apps/cli/src/'))
  {
    return patterns;
  }

  const heldPatterns = heldImports.filter((held) => !held.holderFiles.includes(file)).map((held) => held.pattern);

  return [...patterns, terminalFolderPattern, manifestImportSurfacePattern, ...heldPatterns];
};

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

type PureFile = {
  file: string;
  // Stands in the place of the patterns the path decides, for a file that may import less than its package.
  patterns?: ImportPattern[];
  nodeImports?: NodeImports;
};

const pureFiles: PureFile[] = [
  { file: 'packages/archive/src/*rules.ts' },
  { file: 'packages/release/src/release-tag.ts' },
  { file: 'packages/release/src/third-party-notices.ts' },
  // Every file of the package but the specs, one of which compares recorded documents of packages/proof-system.
  { file: 'packages/contracts-comparison/src/!(*.spec).ts' },
  { file: 'packages/resolver/src/**' },
  // Every file of each folder but those that touch the file system, start a program, or pass on a function that does, and
  // those of the specs.
  { file: `${PROOF_SYSTEM_SOURCE_FOLDER}/!(cargo-rattle|proof-crate|rattle-project|*.spec|*.fixtures).ts` },
  { file: `${PROOF_SYSTEM_SOURCE_FOLDER}/crate/!(*.spec|*.fixtures).ts` },
  {
    file:
      `${PROOF_SYSTEM_SOURCE_FOLDER}/package/!(crate-folders|entries|internal-crates|programs|sources|tests|*.spec|*.fixtures).ts`,
  },
  { file: `${PROOF_SYSTEM_SOURCE_FOLDER}/cargo-rattle/!(format-sources|project-folder|tool-run|*.spec|*.fixtures).ts` },
  // The last entry of a file wins, so these stand behind those of the folders.
  { file: `${PROOF_SYSTEM_SOURCE_FOLDER}/proof-system.ts`, patterns: proofSystemPortPatterns },
  ...proofSystemNeutralFiles.map((file) =>
  {
    return { file: `${PROOF_SYSTEM_SOURCE_FOLDER}/${file}`, patterns: buildProofSystemNeutralPatterns(file) };
  }),
  {
    file: `${PROOF_SYSTEM_SOURCE_FOLDER}/cargo-rattle/tool-project.ts`,
    nodeImports: { moduleName: 'node:path', importNames: ['posix'] },
  },
  {
    file: 'apps/cli/src/command-line.ts',
    // Called with args, parseArgs reads the line it is given and not process.argv.
    nodeImports: { moduleName: 'node:util', importNames: ['parseArgs'] },
  },
  { file: 'apps/cli/src/commands/mcp/{answer,proof-entries}.ts' },
  { file: 'apps/cli/src/lib/bell-install.ts' },
  { file: 'apps/cli/src/lib/package-manager-ids.ts' },
  // Every file of the folder but the two that touch the file system or ask the registry, and the specs.
  { file: 'apps/cli/src/manifest-import/!(foreign-files|import-manifest|*.spec).ts' },
  // Every file of the two folders but the specs.
  { file: 'apps/cli/src/manifest-import/{bazel,foreign}/!(*.spec).ts' },
  {
    file: 'apps/cli/src/manifest-import/foreign/folders.ts',
    // The functions of posix compute on the text of a path and read no file system.
    nodeImports: { moduleName: 'node:path', importNames: ['posix'] },
  },
  {
    file:
      'apps/cli/src/private-packages/{member-scopes,missing-package,reading-token,searched-names,signed-programs}.ts',
  },
  { file: 'apps/cli/src/resolve/**' },
  // A spec holds the workflow against the docs, which it reads from the disk.
  { file: 'apps/cli/src/scaffold/!(*.spec).ts' },
  { file: 'apps/cli/src/update-notice/rules.ts' },
  { file: 'apps/cli/release/npm-release-tag.ts' },
  { file: 'apps/cli/release/binary-names.ts' },
  { file: 'apps/cli/release/package-managers/**' },
  { file: 'apps/cli/release/changelog.ts', patterns: [installFreeReleaseNotesPattern] },
  { file: 'apps/cli/release/pull-request-title.ts', patterns: [installFreeTitleCheckPattern] },
  { file: 'apps/cli/terminal-picture/environment.ts' },
  { file: 'apps/cli/terminal-picture/picture.ts' },
  { file: 'apps/cli/terminal-picture/timeline.ts' },
  { file: 'apps/checker/isolation/recipe.ts' },
  { file: 'apps/checker/isolation/watched-files.ts' },
  { file: 'apps/checker/src/artifact-entry/handed-artifacts.ts' },
  { file: 'apps/checker/src/artifact-entry/plan-check-entry.ts' },
  { file: 'apps/checker/src/check/deadline.ts' },
  { file: 'apps/checker/src/check/result-document.ts' },
  { file: 'apps/checker/src/check/versions.ts' },
  { file: 'apps/checker/src/checker/environment.ts' },
  { file: 'apps/checker/src/passwd-entry.ts' },
  { file: 'apps/checker/src/prover-job.ts' },
  { file: 'apps/checker/src/proving-toolchain.ts' },
  { file: 'apps/kit-publisher/src/release-plan.ts' },
  { file: 'apps/kit-publisher/src/release-text.ts' },
  { file: 'apps/kit-publisher/src/run-report.ts' },
  { file: 'apps/cli/src/output/**' },
  { file: 'apps/cli/src/terminal/animations.ts' },
  { file: 'apps/cli/src/terminal/bar-legend.ts' },
  { file: 'apps/cli/src/terminal/colors.ts' },
  { file: 'apps/cli/src/terminal/draw-plain.ts' },
  { file: 'apps/cli/src/terminal/text-columns.ts' },
  {
    file: 'apps/cli/src/terminal/draw-person.ts',
    // As for frame.ts below.
    nodeImports: { moduleName: 'node:util', importNames: ['styleText'] },
  },
  { file: 'apps/cli/src/toolchain/host.ts' },
  { file: 'apps/cli/src/toolchain/docker/run.ts' },
  { file: 'apps/cli/src/toolchain/docker/faults.ts' },
  {
    file: 'apps/cli/src/terminal/frame.ts',
    // Called with validateStream false, styleText formats a text and reads no stream and no environment; the syntax
    // rule of the pure files holds that option.
    nodeImports: { moduleName: 'node:util', importNames: ['styleText'] },
  },
  { file: 'apps/vscode/src/core/**' },
  { file: BELL_COMMAND_FILE, patterns: [...getFilePatterns(BELL_COMMAND_FILE), editorEntryPattern] },
];

const terminalWriteMessage =
  'terminal/process-terminal.ts alone writes to the terminal: a command reports an event and returns data.';

const clockMessage = 'This file is pure: the caller reads the clock and passes the time in.';
const randomMessage = 'This file is pure: the caller draws the random value and passes it in.';
const styleTextMessage =
  'This file is pure: it calls styleText with the options { validateStream: false } alone, so that styleText reads no stream and no environment.';

export default defineConfig(
  includeIgnoreFile(path.join(import.meta.dirname, '.gitignore')),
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
    rules: {
      // A field named beside a rest is there to leave it out of the rest.
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
  },
  restrictImports(['**/*.{ts,tsx,mts}'], [escapePackagePattern]),
  ...workspaceParts.map((part) => restrictImports([`${part.folder}/**`], partPatterns(part))),
  // A later block wins for the specs it matches: those of packages/contract and packages/resolver keep to allowed.
  ...workspaceParts.map((part) =>
  {
    return restrictImports(
      [`${part.folder}/**/*.{spec,fixtures}.ts`],
      partPatterns({ ...part, allowed: part.allowedInSpecs }),
    );
  }),
  restrictImports(['packages/contract/**'], [...getPartPatterns('packages/contract/**'), nodePattern]),
  // bell.ts and main.ts call the folder terminal through its entry, and the fakes of the specs stand in for its parts.
  restrictImports(['apps/cli/src/**'], getFilePatterns('apps/cli/src/**'), {
    ignores: [...terminalCallerFiles, 'apps/cli/src/testing/**'],
  }),
  ...restrictedFolders.map((folder) => restrictImports([`${folder.path}**`], getFilePatterns(`${folder.path}**`))),
  ...heldImports.flatMap((held) => held.holderFiles).map((files) => restrictImports([files], getFilePatterns(files))),
  restrictImports(terminalCallerFiles, [
    ...getPartPatterns('apps/cli/src/**'),
    terminalEntryPattern,
    ...heldImports.map((held) => held.pattern),
  ]),
  restrictImports(['apps/vscode/src/extension.ts', 'apps/vscode/src/editor/manifest-document.ts'], [
    ...getPartPatterns('apps/vscode/src/**'),
    editorEntryPattern,
  ]),
  restrictImports(['apps/cli/release/check-pull-request-title.ts'], [installFreeTitleCheckPattern]),
  restrictImports(['apps/cli/release/print-changelog-section.ts', 'apps/cli/release/checkout.ts'], [
    installFreeReleaseNotesPattern,
  ]),
  {
    files: ['apps/cli/src/**'],
    ignores: [
      'apps/cli/src/**/*.spec.ts',
      'apps/cli/src/testing/**',
      'apps/cli/src/terminal/process-terminal.ts',
      // Its stdout is the pipe of the bell that started it, never a terminal.
      'apps/cli/src/update-notice/print-answer.ts',
    ],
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
    const patterns = pureFile.patterns ?? getFilePatterns(pureFile.file);

    if (pureFile.nodeImports === undefined)
    {
      return restrictImports([pureFile.file], [...patterns, nodePattern]);
    }

    return restrictImports(
      [pureFile.file],
      [...patterns, buildNodeModuleOnlyPattern(pureFile.nodeImports)],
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
