import type { SpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';
import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';

import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { promisify } from 'node:util';

import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';
import { answerJson, startSpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';
import { createTemporaryFolder } from '@rattlebell/child-process/temporary-folder.fixtures';
import { SPEC_PIN } from '@rattlebell/contract/compilers.fixtures';
import {
  buildSpecImportedToolchain,
  SPEC_BUILD_ARCHIVE,
  SPEC_COMPILER_INTEGRITY,
  SPEC_PROOF_KIT_ARCHIVE,
} from '@rattlebell/contract/listed-toolchains.fixtures';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  specCompiler,
  specDeprecation,
} from '@rattlebell/contract/package-document.fixtures';
import { runTests } from '@vscode/test-electron';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

import type { SuiteReport } from './suite.ts';

const APP_FOLDER = join(import.meta.dirname, '..');
const LIST_PATH = '/api/v1/toolchain-list';
const SEARCH_PATH = '/api/v1/package-search?query=acme__js';

const buildDocumentPath = (name: string): string =>
{
  return `/api/v1/packages/${name}/document`;
};

const manifestText = `{
  "name": "acme__app",
  "version": "0.1.0",
  "description": "An app.",
  "license": "MIT",
  "rattle": "${SPEC_PIN}",
  "dependencies": {
    "acme__http": "^1.0.0",
    "acme__old": "^1.0.0",
    "acme__strings": "^9.0.0",
    "acme__local": { "path": "../local" }
  }
}
`;

const buildDocumentText = (params: {
  name: string;
  versions: Record<string, SpecPlatform>;
  isDeprecated?: boolean;
}): string =>
{
  const versions = Object.entries(params.versions).map(([version, platform]) =>
  {
    return buildSpecPackageVersion({
      name: params.name,
      version: version,
      platform: platform,
      deprecation: params.isDeprecated === true ? specDeprecation : null,
    });
  });

  return JSON.stringify(buildSpecPackageDocumentFromVersions({ name: params.name, versions: versions }));
};

const startPackageRegistry = (): Promise<SpecRegistry> =>
{
  const toolchain = buildSpecImportedToolchain({
    compiler: specCompiler,
    importedAt: '2026-01-01T00:00:00.000Z',
    proofKit: null,
  });
  const listing = {
    name: 'acme__json',
    owner: 'acme',
    description: 'A JSON parser.',
    latestVersion: '1.0.0',
    latestVersionCheckState: 'accepted',
    updatedAt: '2026-01-01T00:00:00.000Z',
    weeklyDownloads: 1,
  };

  return startSpecRegistry({
    [buildDocumentPath('acme__http')]: answerJson(
      200,
      buildDocumentText({
        name: 'acme__http',
        versions: { '1.0.0': 'accepted', '1.2.0': 'accepted', '2.0.0': 'accepted', '3.0.0': 'refused' },
      }),
    ),
    [buildDocumentPath('acme__old')]: answerJson(
      200,
      buildDocumentText({ name: 'acme__old', versions: { '1.0.0': 'accepted' }, isDeprecated: true }),
    ),
    [buildDocumentPath('acme__strings')]: answerJson(
      200,
      buildDocumentText({ name: 'acme__strings', versions: { '1.0.0': 'accepted' } }),
    ),
    [LIST_PATH]: answerJson(200, JSON.stringify({ toolchains: [toolchain] })),
    [SEARCH_PATH]: answerJson(
      200,
      JSON.stringify({ packages: [listing], similarPackages: [], nextCursor: null }),
    ),
  });
};

type PackedExtension = {
  folderPath: string;
  id: string;
  lowestEditorVersion: string;
};

const unpackExtension = async (): Promise<PackedExtension> =>
{
  const unpackedPath = await createTemporaryFolder();

  await promisify(execFile)('unzip', [
    '-q',
    join(APP_FOLDER, 'dist/rattlebell-vscode.vsix'),
    '-d',
    unpackedPath,
  ]);

  const folderPath = join(unpackedPath, 'extension');
  // JSON.parse returns any; vsce packs no manifest without these fields.
  const manifest = JSON.parse(await readFile(join(folderPath, 'package.json'), 'utf8')) as {
    publisher: string;
    name: string;
    engines: { vscode: string; };
  };
  const lowestEditorVersion = /\d+\.\d+\.\d+/u.exec(manifest.engines.vscode)?.[0];

  if (lowestEditorVersion === undefined)
  {
    throw new Error(`engines.vscode names no version: ${manifest.engines.vscode}`);
  }

  return {
    folderPath: folderPath,
    id: `${manifest.publisher}.${manifest.name}`,
    lowestEditorVersion: lowestEditorVersion,
  };
};

// The suite as CommonJS, since the Node.js of the lowest VS Code runs no TypeScript.
const bundleSuite = async (): Promise<string> =>
{
  const suitePath = join(await createTemporaryFolder(), 'suite.cjs');

  await build({
    entryPoints: [join(import.meta.dirname, 'suite.ts')],
    outfile: suitePath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vscode'],
    logLevel: 'silent',
  });

  return suitePath;
};

// null where nobody wrote the file.
const readFileText = (path: string): Promise<string | null> =>
{
  return readFile(path, 'utf8').catch(() => null);
};

type EditorRun = {
  report: SuiteReport;
  workspacePath: string;
  secondProjectPath: string;
  // The folder, the arguments, and the rattlebell.json the program of the user settings found, null where it never ran.
  bellRecord: string | null;
  testRecord: string | null;
  explorerRecord: string | null;
  lintRecord: string | null;
  coverageRecord: string | null;
  strengthRecord: string | null;
  mutationRecord: string | null;
  formatRecord: string | null;
  savedSource: string | null;
  proofRecord: string | null;
  treeRecord: string | null;
  whyRecord: string | null;
  dependentsRecord: string | null;
  // Of the program the workspace names.
  workspaceBellRecord: string | null;
  registry: SpecRegistry;
  workspaceRegistry: SpecRegistry;
};

// Only the first project has a failure. Running that failure again should ask for just the one function.
const buildTestAnswers = (recordFolder: string, firstPath: string): string =>
{
  const first = { target: { kind: 'library' }, name: 'tests::rounds' };
  const second = { target: { kind: 'program', name: 'serve' }, name: 'smoke' };
  const result = { name: 'app', target: null, nameFilter: null, durationMs: 42 };
  const listing = { ...result, listed: true, tests: [first, second] };
  const counts = { passed: 1, failed: 0, leftOut: 1 };
  const passed = { ...first, outcome: 'passed' };
  const ignored = { ...second, outcome: 'left-out', reason: null };
  const run = { ...result, counts: counts, proof: null, tests: [passed, ignored] };
  const failure = { crateName: 'app', message: 'assertion failed', place: null, printedText: 'before the panic' };
  const failed = {
    ...run,
    counts: { ...counts, passed: 0, failed: 1 },
    tests: [{ ...first, outcome: 'failed', failure: failure }, ignored],
  };
  const retry = { ...run, counts: { ...counts, leftOut: 0 }, tests: [passed] };
  const answer = (value: unknown) => JSON.stringify({ ok: true, result: value });

  return `if [ "$1" = test ] && [ "$2" = --json ]; then
  printf '%s|%s\\n' "$PWD" "$*" >> '${recordFolder}/explorer.txt'
  case "$*" in
    *--list) echo '${answer(listing)}' ;;
    *--exact*) echo '${answer(retry)}' ;;
    *)
      if [ "$PWD" = '${firstPath}' ]; then
        echo '${answer(failed)}'
        exit 2
      fi
      echo '${answer(run)}' ;;
  esac
  exit 0
fi`;
};

// A failed compilation on the second run leaves the other project's warning in Problems. Both finish cleanly on the third.
const buildLintAnswers = (recordFolder: string, firstPath: string, secondPath: string): string =>
{
  const warning = {
    name: 'unused_variables',
    level: 'warning',
    subject: 'code',
    message: 'unused variable',
    suggestion: null,
    place: { path: 'src/lib.rt', line: 2, column: 8 },
  };
  const contract = {
    ...warning,
    name: 'always_true',
    subject: 'contract',
    message: 'always holds',
    suggestion: 'Check the result.',
    place: { path: 'crates/codec/src/lib.rt', line: 3, column: 5 },
  };
  const error = { code: 'build-failed', message: 'Broken.', fix: 'Run bell build.' };
  const answer = (path: string, lints: unknown[]) =>
  {
    return JSON.stringify({ ok: true, result: { projectName: 'app', projectFolder: path, lints: lints } });
  };

  return `if [ "$1" = lint ]; then
  printf '%s|%s\\n' "$PWD" "$*" >> '${recordFolder}/lint.txt'
  if [ "$PWD" = '${firstPath}' ]; then
    if [ ! -e linted ]; then
      touch linted
      echo '${answer(firstPath, [contract])}'
      exit 2
    elif [ ! -e retried ]; then
      touch retried
      echo '${JSON.stringify({ ok: false, error: error })}'
      exit 1
    fi
    echo '${answer(firstPath, [])}'
  else
    if [ ! -e retried ]; then
      if [ -e linted ]; then touch retried; fi
      touch linted
      echo '${answer(secondPath, [warning])}'
      exit 3
    fi
    echo '${answer(secondPath, [])}'
  fi
  exit 0
fi`;
};

const buildCoverageAnswers = (recordFolder: string, firstPath: string, secondPath: string): string =>
{
  const answer = (projectFolder: string, partial: boolean) =>
  {
    const path = partial ? 'app::scale' : 'app::volume';

    return JSON.stringify({
      ok: true,
      result: {
        projectFolder: projectFolder,
        name: 'app',
        version: '1.0.0',
        compiler: specCompiler,
        origin: 'project-build',
        path: null,
        coverage: { total: 2, withClauses: 1, withoutClauses: partial ? 0 : 1, incomplete: partial ? 1 : 0 },
        gaps: [{
          path: path,
          compilerPath: path,
          reason: partial ? 'incomplete' : 'no-clauses',
          place: partial
            ? { path: 'src/lib.rt', line: 2, column: 1 }
            : { path: 'crates/codec/src/lib.rt', line: 3, column: 5 },
        }],
      },
    });
  };

  return `if [ "$1" = docs ]; then
  printf '%s|%s\\n' "$PWD" "$*" >> '${recordFolder}/coverage.txt'
  if [ "$PWD" = '${firstPath}' ]; then
    echo '${answer(firstPath, false)}'
  else
    echo '${answer(secondPath, true)}'
  fi
  exit 0
fi`;
};

const buildStrengthAnswers = (recordFolder: string, firstPath: string, secondPath: string): string =>
{
  const fixed = {
    name: 'width',
    total: true,
    verdict: 'fixed',
    markedLoose: null,
    place: { path: 'crates/codec/src/lib.rt', line: 3, column: 1 },
  };
  const loose = {
    ...fixed,
    verdict: 'loose',
    witness: { inputs: 'v = 0', first: 'result = 0', second: 'result = 1' },
  };
  const open = {
    ...fixed,
    name: 'act',
    verdict: 'open',
    reason: 'returns nothing',
    place: { path: 'src/lib.rt', line: 2, column: 1 },
  };
  const answer = (projectFolder: string, functions: unknown[]) =>
  {
    return JSON.stringify({
      ok: true,
      result: { projectName: 'app', projectFolder: projectFolder, functions: functions },
    });
  };

  return `if [ "$1" = strength ]; then
  printf '%s|%s\\n' "$PWD" "$*" >> '${recordFolder}/strength.txt'
  if [ "$PWD" = '${firstPath}' ]; then
    echo '${answer(firstPath, [fixed, loose, { ...loose, markedLoose: 'either representation' }])}'
  else
    echo '${answer(secondPath, [open])}'
  fi
  exit 0
fi`;
};

// The second project's dependency uses the same path as the first project. Only a project file gets a diagnostic.
const buildProofAnswers = (recordFolder: string, firstPath: string): string =>
{
  const place = { path: 'crates/codec/src/lib.rt', line: 3, column: 5 };
  const entry = { name: 'app', version: '1.0.0' };
  const rejected = { state: 'refused', cause: { kind: 'source-rejected', message: 'not in scope', place: place } };
  const accepted = {
    state: 'accepted',
    cause: { kind: 'proved', assumed: { functionNames: [], isComplete: true } },
  };
  const provenance = {
    proofSystem: { name: 'cargo-rattle', methodVersion: 3 },
    compilerIntegrity: SPEC_COMPILER_INTEGRITY,
    buildIntegrity: SPEC_BUILD_ARCHIVE.integrity,
    proofKitIntegrity: SPEC_PROOF_KIT_ARCHIVE.integrity,
    bellVersion: '0.15.0',
  };
  const check = (answer: unknown) =>
  {
    return JSON.stringify({
      ok: true,
      result: { compiler: specCompiler, provenance: provenance, packages: [{ ...entry, answer: answer }] },
    });
  };
  const brokenBy = { values: [{ name: 'n', value: '0' }], caveat: null };
  const goal = { functionName: 'width', place: place, message: 'lower bound', brokenBy: brokenBy };
  const open = { state: 'refused', cause: { kind: 'goals-unproved', goals: [goal], goalCount: 1 } };
  const geometry = { name: 'geometry', version: '1.0.0' };
  const blocked = { state: 'refused', cause: { kind: 'dependency-refused', ...geometry } };
  const prove = (packages: unknown[]) => JSON.stringify({ ok: true, result: { packages: packages } });

  return `if [ "$1" = check ] || [ "$1" = prove ]; then
  printf '%s|%s\\n' "$PWD" "$*" >> '${recordFolder}/proofs.txt'
  if [ "$1" = check ]; then
    if [ "$PWD" = '${firstPath}' ]; then
      echo '${check(rejected)}'
      exit 2
    fi
    echo '${check(accepted)}'
    exit 0
  fi
  if [ "$PWD" = '${firstPath}' ]; then
    echo '${prove([{ ...entry, answer: open }])}'
    exit 2
  fi
  echo '${prove([{ ...geometry, answer: rejected }, { ...entry, answer: blocked }])}'
  exit 1
fi`;
};

const buildMutationAnswers = (recordFolder: string, firstPath: string, secondPath: string): string =>
{
  const change = {
    functionPath: 'app::volume',
    kind: 'arithmetic',
    original: '*',
    replacement: '/',
    place: { path: 'crates/codec/src/lib.rt', line: 3, column: 1 },
    outcome: { state: 'survived' },
  };
  const caught = { ...change, outcome: { state: 'caught', message: 'a goal is open', place: null } };
  const undecided = {
    ...change,
    functionPath: 'app::scale',
    place: { path: 'src/lib.rt', line: 2, column: 1 },
    outcome: { state: 'undecided', message: 'the try timed out' },
  };
  const other = { path: 'crates/codec/src/other.rt', line: 1, column: 1 };
  const rejection = {
    code: 'build-failed',
    message: 'The compiler rejected two sources.',
    fix: 'Run bell build.',
    rejectedSources: {
      projectFolder: firstPath,
      projectName: 'app',
      errors: [
        { crateName: 'app', message: 'Unknown value.', place: other },
        { crateName: 'app', message: 'Missing call.', place: change.place },
      ],
    },
  };
  const answer = (projectFolder: string, mutants: unknown[]) =>
  {
    return JSON.stringify({
      ok: true,
      result: {
        projectFolder: projectFolder,
        name: 'app',
        version: '1.0.0',
        unmutatedFunctions: [],
        mutants: mutants,
        stoppedBy: null,
        failsOnSurvivors: false,
      },
    });
  };

  return `if [ "$1" = mutate ]; then
  printf '%s|%s\\n' "$PWD" "$*" >> '${recordFolder}/mutation.txt'
  if [ "$7" = '${other.path}' ]; then
    echo '${JSON.stringify({ ok: false, error: rejection })}'
    exit 1
  fi
  if [ "$PWD" = '${firstPath}' ]; then
    echo '${answer(firstPath, [caught, change])}'
  else
    echo '${answer(secondPath, [undecided])}'
  fi
  exit 0
fi`;
};

const runEditor = async (isTrusted: boolean): Promise<EditorRun> =>
{
  const extension = await unpackExtension();
  const suitePath = await bundleSuite();
  const registry = await startPackageRegistry();
  const workspaceRegistry = await startSpecRegistry({});
  const recordFolder = await createTemporaryFolder();
  const workspacePath = await createTemporaryFolder();
  const secondProjectPath = join(recordFolder, 'other project');
  const emptyPath = join(recordFolder, 'empty');
  const workspaceFile = join(recordFolder, 'projects.code-workspace');
  const userDataPath = await createTemporaryFolder();
  const reportPath = join(recordFolder, 'report.json');
  const bellRecordPath = join(recordFolder, 'bell.txt');
  const workspaceBellRecordPath = join(recordFolder, 'workspace-bell.txt');
  // In a folder below paired it succeeds only while the one beside it runs too.
  const bellFolder = await createSpecProgram(
    'bell',
    `${buildTestAnswers(recordFolder, workspacePath)}
${buildLintAnswers(recordFolder, workspacePath, secondProjectPath)}
${buildProofAnswers(recordFolder, workspacePath)}
${buildCoverageAnswers(recordFolder, workspacePath, secondProjectPath)}
${buildStrengthAnswers(recordFolder, workspacePath, secondProjectPath)}
${buildMutationAnswers(recordFolder, workspacePath, secondProjectPath)}
if [ "$1" = fmt ]; then
  { pwd;printf '%s\\n' "$@"; cat; } > '${recordFolder}/format.txt'
  printf '%s\\n' '{"ok":true,"result":{"source":"stdin","isCheck":false,"isChanged":true,"text":"fn draft() {}\\n"}}'
  exit 0
fi
case "$PWD" in
*/paired/*)
  touch started
  for _ in $(seq 100); do
    [ -e ../first/started ] && [ -e ../second/started ] && exit 0
    sleep 0.1
  done
  exit 1;;
esac
if [ "$1" = tree ] && [ "$2" = --invert ]; then
  { pwd;printf '%s\\n' "$@"; } > '${recordFolder}/dependents.txt'
  exit 0
fi
case "$1" in
tree|why|test)
  { pwd;printf '%s\\n' "$@"; } > '${recordFolder}'/"$1".txt
  exit 0;;
esac
{ pwd;printf '%s\\n' "$@"; cat rattlebell.json; } > '${bellRecordPath}'
`,
  );
  const workspaceBellFolder = await createSpecProgram(
    'bell',
    `echo started > '${workspaceBellRecordPath}'
`,
  );
  const userSettings = {
    'rattlebell.registry': registry.url,
    'rattlebell.bellPath': join(bellFolder, 'bell'),
    'rattlebell.macCompilerPath': '/user/Rattle Compiler',
    'security.workspace.trust.startupPrompt': 'never',
    'security.workspace.trust.banner': 'never',
  };
  const workspaceSettings = {
    'rattlebell.registry': workspaceRegistry.url,
    'rattlebell.registryLookups': false,
    'rattlebell.bellPath': join(workspaceBellFolder, 'bell'),
    'rattlebell.macCompilerPath': '/workspace/compiler',
  };

  await mkdir(join(userDataPath, 'User'));
  await writeFile(join(userDataPath, 'User/settings.json'), JSON.stringify(userSettings));
  await mkdir(join(workspacePath, '.vscode'));
  await writeFile(join(workspacePath, '.vscode/settings.json'), JSON.stringify(workspaceSettings));
  await writeFile(join(workspacePath, 'rattlebell.json'), manifestText);
  await mkdir(join(workspacePath, 'crates/codec/src'), { recursive: true });
  await writeFile(join(workspacePath, 'crates/codec/src/lib.rt'), 'pub fn one() -> u8\n    ensures {\n    ⊤ } { 1 }\n');
  await writeFile(join(workspacePath, 'crates/codec/src/other.rt'), 'fn other() {}\n');
  await mkdir(join(secondProjectPath, '.vscode'), { recursive: true });
  await writeFile(
    join(secondProjectPath, 'rattlebell.json'),
    JSON.stringify({
      name: 'acme__site',
      version: '0.1.0',
      description: 'A site.',
      license: 'MIT',
      root: 'src/main.rt',
    }),
  );
  for (
    const file of [
      'src/main.rt',
      'bins/serve/src/main.rt',
      'bins/2048/src/main.rs',
      'bins/no-main/src/main.rt',
      'bins/empty/src/lib.rt',
    ]
  )
  {
    const path = join(secondProjectPath, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'fn main() {}\n');
  }
  const formatPath = join(isTrusted ? secondProjectPath : workspacePath, 'format me.rt');
  await writeFile(formatPath, 'fn saved() {}\n');
  await writeFile(
    join(secondProjectPath, '.vscode/tasks.json'),
    JSON.stringify({
      version: '2.0.0',
      tasks: [
        { type: 'rattlebell-project', action: 'build', group: { kind: 'build', isDefault: true } },
        { type: 'rattlebell-project', action: 'test', label: 'Test serve', bin: 'serve', group: 'test' },
        {
          type: 'rattlebell-project',
          action: 'build --check',
          label: 'Mac source check',
          bin: 'serve',
          release: true,
          target: 'aarch64-darwin',
        },
        {
          type: 'rattlebell-project',
          action: 'build',
          label: 'Mac release',
          bin: 'serve',
          release: true,
          target: 'aarch64-darwin',
          group: 'build',
        },
      ],
    }),
  );
  await mkdir(join(emptyPath, 'rattlebell.json'), { recursive: true });
  await writeFile(
    workspaceFile,
    JSON.stringify({
      folders: [workspacePath, secondProjectPath, emptyPath].map((path) => ({ path: path })),
      settings: workspaceSettings,
    }),
  );

  for (const name of ['first', 'second'])
  {
    await mkdir(join(workspacePath, 'paired', name), { recursive: true });
    await writeFile(join(workspacePath, 'paired', name, 'rattlebell.json'), '{}');
  }

  const outputChunks: string[] = [];
  const output = new Writable({
    write: (chunk, _, onWritten) =>
    {
      outputChunks.push(String(chunk));
      onWritten();
    },
  });
  const failure = await runTests({
    version: extension.lowestEditorVersion,
    cachePath: join(APP_FOLDER, '.vscode-test'),
    extensionDevelopmentPath: extension.folderPath,
    extensionTestsPath: suitePath,
    extensionTestsEnv: {
      RATTLEBELL_EXTENSION_ID: extension.id,
      RATTLEBELL_LOGS_PATH: join(userDataPath, 'logs'),
      RATTLEBELL_SUITE_REPORT: reportPath,
    },
    // Off, VS Code trusts every workspace.
    enableWorkspaceTrust: !isTrusted,
    launchArgs: [
      isTrusted ? workspaceFile : workspacePath,
      '--disable-extensions',
      '--user-data-dir',
      userDataPath,
      '--extensions-dir',
      join(userDataPath, 'extensions'),
    ],
    stdout: output,
    stderr: output,
  }).then(() => null, String);
  const reportText = await readFileText(reportPath);

  if (failure !== null || reportText === null)
  {
    throw new Error(`VS Code ran no suite to its end: ${failure ?? 'no report'}
${outputChunks.join('')}`);
  }

  return {
    // The suite writes its report by this type.
    report: JSON.parse(reportText) as SuiteReport,
    workspacePath: workspacePath,
    secondProjectPath: secondProjectPath,
    bellRecord: await readFileText(bellRecordPath),
    testRecord: await readFileText(join(recordFolder, 'test.txt')),
    explorerRecord: await readFileText(join(recordFolder, 'explorer.txt')),
    lintRecord: await readFileText(join(recordFolder, 'lint.txt')),
    coverageRecord: await readFileText(join(recordFolder, 'coverage.txt')),
    strengthRecord: await readFileText(join(recordFolder, 'strength.txt')),
    mutationRecord: await readFileText(join(recordFolder, 'mutation.txt')),
    formatRecord: await readFileText(join(recordFolder, 'format.txt')),
    savedSource: await readFileText(formatPath),
    proofRecord: await readFileText(join(recordFolder, 'proofs.txt')),
    treeRecord: await readFileText(join(recordFolder, 'tree.txt')),
    whyRecord: await readFileText(join(recordFolder, 'why.txt')),
    dependentsRecord: await readFileText(join(recordFolder, 'dependents.txt')),
    workspaceBellRecord: await readFileText(workspaceBellRecordPath),
    registry: registry,
    workspaceRegistry: workspaceRegistry,
  };
};

const fixedManifestText = manifestText.replace('"acme__http": "^1.0.0"', '"acme__http": "^2.0.0"');

const expectEditorHelp = (run: EditorRun): void =>
{
  expect(run.report.failures).toEqual([]);
  expect(run.report.isActiveAtOtherFile).toBe(true);
  expect(run.report.isLoadedAtOtherFile).toBe(false);
  expect(run.report.isLoadedAtManifest).toBe(true);

  // 2 is Information, 3 is Hint, and the tag 2 is Deprecated.
  expect(run.report.marks).toMatchObject([
    { severity: 3, tags: [], text: '"^1.0.0"' },
    { severity: 2, tags: [2], text: '"^1.0.0"' },
    { severity: 2, tags: [], text: '"^9.0.0"' },
  ]);
  expect(run.report.marks[0]?.message).toContain('2.0.0');
  expect(run.report.marks[1]?.message).toContain('No longer maintained.');
  expect(run.report.hoverTexts.join('\n')).toContain(run.registry.url);
  expect(run.report.nameCompletions).toEqual([{
    label: 'acme__json',
    insertedText: '"acme__json": "$0"',
    replacedText: '"acme__js"',
    detail: '@acme/json',
  }]);
  expect(run.report.rangeCompletions).toMatchObject([
    { label: '^2.0.0', insertedText: '"^2.0.0"', replacedText: '"^1.0.0"', detail: null },
    { label: '^1.2.0', insertedText: '"^1.2.0"', replacedText: '"^1.0.0"', detail: null },
    { label: '^1.0.0', insertedText: '"^1.0.0"', replacedText: '"^1.0.0"', detail: null },
    { label: '^3.0.0', insertedText: '"^3.0.0"', replacedText: '"^1.0.0"' },
  ]);
  expect(run.report.rangeCompletions[3]?.detail).not.toBeNull();
  expect(run.report.quickFixTitles).toEqual(['Use ^2.0.0']);
  expect(run.report.fixedText).toBe(fixedManifestText);
};

// Names alone: no range, no path dependency, no token, and each question once.
const expectNamesAlone = (run: EditorRun): void =>
{
  expect(run.registry.requests.toSorted((left, right) => left.path.localeCompare(right.path))).toEqual(
    [
      SEARCH_PATH,
      buildDocumentPath('acme__http'),
      buildDocumentPath('acme__old'),
      buildDocumentPath('acme__strings'),
      LIST_PATH,
    ]
      .toSorted((left, right) => left.localeCompare(right))
      .map((path) => ({ path: path, authorization: null })),
  );
  expect(run.workspaceRegistry.requests).toEqual([]);
};

it('packs the extension under the id the stores know', async () =>
{
  const extension = await unpackExtension();

  expect(extension.id).toBe('rattlebell.rattlebell');
});

it('helps in a trusted workspace and starts bell on the saved file', async () =>
{
  const run = await runEditor(true);

  expect(run.report.isTrusted).toBe(true);
  expect(run.report.failures).toEqual([]);
  const call = `test --json --offline --registry ${run.registry.url}`;
  expect(run.explorerRecord).toBe(`${run.workspacePath}|${call} --list
${run.secondProjectPath}|${call} --list
${run.workspacePath}|${call}
${run.secondProjectPath}|${call}
${run.workspacePath}|${call} --lib --exact -- tests::rounds
`);
  const lint = `lint --json --offline --registry ${run.registry.url}`;
  expect(run.lintRecord).toBe(`${run.workspacePath}|${lint}\n${run.secondProjectPath}|${lint}\n`.repeat(3));
  const warning = {
    file: join(run.secondProjectPath, 'src/lib.rt'),
    severity: 1,
    code: 'unused_variables',
    message: 'unused variable',
    line: 1,
    column: 7,
  };
  expect(run.report.lintProblems).toEqual([
    {
      file: join(run.workspacePath, 'crates/codec/src/lib.rt'),
      severity: 0,
      code: 'always_true',
      message: 'always holds\nSuggestion: Check the result.',
      line: 2,
      column: 4,
    },
    warning,
  ]);
  expect(run.report.afterLintEdit).toEqual([warning]);
  expect(run.report.afterLintError).toEqual([warning]);
  expect(run.report.afterLintRefresh).toEqual([]);
  expect(run.formatRecord).toBe(`${run.secondProjectPath}
fmt
--json
--offline
--registry
${run.registry.url}
--stdin
--
format me.rt
fn draft( ){}
`);
  expect(run.report.formattedText).toBe('fn draft() {}\n');
  expect(run.report.afterUndo).toBe('fn draft( ){}\n');
  expect(run.savedSource).toBe('fn saved() {}\n');
  const proofArgs = `--json --offline --registry ${run.registry.url}`;
  expect(run.proofRecord).toBe(`${run.workspacePath}|check ${proofArgs}
${run.secondProjectPath}|check ${proofArgs}
${run.workspacePath}|prove ${proofArgs}
${run.secondProjectPath}|prove ${proofArgs}
`);
  const source = { file: join(run.workspacePath, 'crates/codec/src/lib.rt'), severity: 0, line: 2, column: 4 };
  expect(run.report.checkProblems).toEqual([{ ...source, code: 'source-rejected', message: 'not in scope' }]);
  expect(run.report.proveProblems).toEqual([{
    ...source,
    code: 'open-goal',
    message: 'Open goal in width\nlower bound\nThe proof cannot rule out n = 0.',
  }]);
  expect(run.report.checkAfterProve).toEqual([]);
  expect(run.report.lintsAfterProof).toEqual(run.report.lintProblems);
  const coverage = `docs --contract-coverage --json --offline --registry ${run.registry.url}`;
  expect(run.coverageRecord).toBe(`${run.workspacePath}|${coverage}\n${run.secondProjectPath}|${coverage}\n`);
  const incomplete = {
    file: join(run.secondProjectPath, 'src/lib.rt'),
    severity: 1,
    code: 'incomplete-contract',
    line: 1,
    column: 0,
    message: 'The compiler could not read the whole contract of app::scale.',
  };
  expect(run.report.coverageProblems).toEqual([incomplete, {
    file: join(run.workspacePath, 'crates/codec/src/lib.rt'),
    severity: 1,
    code: 'missing-contract',
    line: 2,
    column: 4,
    message: 'app::volume has no contract clauses.',
  }]);
  expect(run.report.coverageAfterProof).toEqual(run.report.coverageProblems);
  expect(run.report.coverageAfterEdit).toEqual([incomplete]);
  const strength = `strength --json --offline --registry ${run.registry.url}`;
  expect(run.strengthRecord).toBe(`${run.workspacePath}|${strength}\n${run.secondProjectPath}|${strength}\n`);
  const question = {
    file: join(run.secondProjectPath, 'src/lib.rt'),
    severity: 1,
    code: 'open-contract',
    line: 1,
    column: 0,
    message: 'The compiler could not decide whether act has a fixed outcome.\nreturns nothing',
  };
  expect(run.report.strengthProblems).toEqual([{
    file: join(run.workspacePath, 'crates/codec/src/lib.rt'),
    severity: 1,
    code: 'loose-contract',
    line: 2,
    column: 0,
    message: 'The contract of width allows both outcomes with v = 0.\nresult = 0\nresult = 1',
  }, question]);
  expect(run.report.strengthAfterProof).toEqual(run.report.strengthProblems);
  expect(run.report.strengthAfterEdit).toEqual([question]);
  const mutation = `mutate --json --offline --registry ${run.registry.url}`;
  expect(run.mutationRecord).toBe(
    `${run.workspacePath}|${mutation}\n${run.secondProjectPath}|${mutation}\n`
      + `${run.workspacePath}|${mutation} -- crates/codec/src/lib.rt\n`
      + `${run.workspacePath}|${mutation} -- crates/codec/src/other.rt\n`,
  );
  const undecided = {
    file: join(run.secondProjectPath, 'src/lib.rt'),
    severity: 1,
    code: 'undecided-mutation',
    line: 1,
    column: 0,
    message: 'In app::scale, `*` became `/`.\n'
      + 'The run could not decide whether the contract catches this change: the try timed out',
  };
  expect(run.report.mutationProblems).toEqual([{
    file: join(run.workspacePath, 'crates/codec/src/lib.rt'),
    severity: 1,
    code: 'survived-mutation',
    line: 2,
    column: 0,
    message: 'In app::volume, `*` became `/`.\n'
      + 'The proof accepted this change. Check whether it alters the behavior you want.',
  }, undecided]);
  expect(run.report.mutationAfterProof).toEqual(run.report.mutationProblems);
  expect(run.report.mutationAfterEdit).toEqual([undecided]);
  // The run on one file brings back its finding and keeps the one of the other project.
  expect(run.report.mutationAfterFile).toEqual(run.report.mutationProblems);
  // A compiler error in a sibling must leave the finding of its earlier run in place too.
  expect(run.report.mutationAfterRejection).toEqual([{
    file: join(run.workspacePath, 'crates/codec/src/other.rt'),
    severity: 0,
    code: 'source-rejected',
    line: 0,
    column: 0,
    message: 'Unknown value.',
  }, ...run.report.mutationProblems]);
  expect(run.report.projectTasks).toEqual([0, 1].flatMap((folder) => [
    { folder: folder, name: 'bell build', group: 'build' },
    ...(folder === 1
      ? [
        { folder: folder, name: 'bell build --bin 2048', group: 'build' },
        { folder: folder, name: 'bell build --bin serve', group: 'build' },
        { folder: folder, name: 'bell build --bin site', group: 'build' },
      ]
      : []),
    { folder: folder, name: 'bell build --check', group: null },
    ...(folder === 1
      ? ['2048', 'serve', 'site'].map((bin) => ({
        folder: folder,
        name: `bell build --check --bin ${bin}`,
        group: null,
      }))
      : []),
    ...(process.platform === 'darwin' && process.arch === 'arm64'
      ? [
        { folder: folder, name: 'bell build --check --target aarch64-darwin', group: null },
        ...(folder === 1
          ? ['2048', 'serve', 'site'].map((bin) => ({
            folder: folder,
            name: `bell build --check --target aarch64-darwin --bin ${bin}`,
            group: null,
          }))
          : []),
        { folder: folder, name: 'bell build --target aarch64-darwin', group: 'build' },
        ...(folder === 1
          ? ['2048', 'serve', 'site'].map((bin) => ({
            folder: folder,
            name: `bell build --target aarch64-darwin --bin ${bin}`,
            group: 'build',
          }))
          : []),
      ]
      : []),
    { folder: folder, name: 'bell check', group: null },
    { folder: folder, name: 'bell fmt --check', group: null },
    { folder: folder, name: 'bell lint', group: null },
    { folder: folder, name: 'bell mutate --list', group: null },
    { folder: folder, name: 'bell prove', group: null },
    { folder: folder, name: 'bell strength --fail-on-loose', group: null },
    { folder: folder, name: 'bell test', group: 'test' },
    ...(folder === 1
      ? [
        { folder: folder, name: 'bell test --bin 2048', group: 'test' },
        { folder: folder, name: 'bell test --bin site', group: 'test' },
        { folder: folder, name: 'Mac release', group: 'build' },
        { folder: folder, name: 'Mac source check', group: null },
        { folder: folder, name: 'Test serve', group: 'test' },
      ]
      : []),
  ]));
  expect(run.report.macBuildArgs).toEqual([
    'build',
    '--release',
    '--target',
    'aarch64-darwin',
    '--compiler',
    '/user/Rattle Compiler',
    '--bin',
    'serve',
    '--registry',
    run.registry.url,
  ]);
  expect(run.report.macCheckArgs).toEqual([
    'build',
    '--check',
    '--release',
    '--target',
    'aarch64-darwin',
    '--compiler',
    '/user/Rattle Compiler',
    '--bin',
    'serve',
    '--registry',
    run.registry.url,
  ]);
  expect(run.report.defaultBuildFolders).toEqual([1]);
  expect(run.report.testExitCodes).toEqual([0]);
  expect(run.testRecord).toBe(`${run.secondProjectPath}
test
--bin
serve
--registry
${run.registry.url}
`);
  expect(run.report.installExitCodes).toEqual([0]);
  expect(run.report.graphExitCodes).toEqual([0, 0, 0]);
  expect(run.report.pairedExitCodes).toEqual([0, 0]);
  expect(run.workspaceBellRecord).toBeNull();
  expectEditorHelp(run);
  expect(run.bellRecord).toBe(`${run.workspacePath}
install
--registry
${run.registry.url}
${fixedManifestText}`);
  expect(run.treeRecord).toBe(`${run.workspacePath}
tree
--registry
${run.registry.url}
--offline
`);
  expect(run.dependentsRecord).toBe(`${run.workspacePath}
tree
--invert
--registry
${run.registry.url}
--offline
--
@acme/local
`);
  expect(run.whyRecord).toBe(`${run.workspacePath}
why
--registry
${run.registry.url}
--offline
--
@acme/local
`);
  expectNamesAlone(run);
});

it('helps in a workspace that is not trusted and starts no program', async () =>
{
  const run = await runEditor(false);

  expect(run.report.isTrusted).toBe(false);
  expect(run.explorerRecord).toBeNull();
  expect(run.lintRecord).toBeNull();
  expect(run.coverageRecord).toBeNull();
  expect(run.report.coverageProblems).toEqual([]);
  expect(run.strengthRecord).toBeNull();
  expect(run.report.strengthProblems).toEqual([]);
  expect(run.mutationRecord).toBeNull();
  expect(run.report.mutationProblems).toEqual([]);
  expect(run.proofRecord).toBeNull();
  expect(run.formatRecord).toBeNull();
  expect(run.report.formattedText).toBe('fn draft( ){}\n');
  expect(run.savedSource).toBe('fn saved() {}\n');
  expect(run.report.checkProblems).toEqual([]);
  expect(run.report.proveProblems).toEqual([]);
  expect(run.report.lintProblems).toEqual([]);
  expect(run.testRecord).toBeNull();
  expect(run.report.installExitCodes).toEqual([]);
  expect(run.report.graphExitCodes).toEqual([]);
  expect(run.report.pairedExitCodes).toEqual([]);
  expect(run.bellRecord).toBeNull();
  expect(run.treeRecord).toBeNull();
  expect(run.whyRecord).toBeNull();
  expect(run.dependentsRecord).toBeNull();
  expect(run.workspaceBellRecord).toBeNull();
  expectEditorHelp(run);
  expectNamesAlone(run);
});
