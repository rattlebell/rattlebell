import type * as FileSystem from 'node:fs/promises';

import { chmod, chown, link, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { toSystemFileMode } from '@rattlebell/archive/archive.fixtures';
import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { formatCommandJsonDocumentSchema } from '@rattlebell/contract/format-command';
import { findSourceFolderFilePaths } from '@rattlebell/proof-system/package/sources';
import { describe, expect, it, vi } from 'vitest';

import type { FormatCommandJsonDocument } from '@rattlebell/contract/format-command';
import type { FormatAnswer, FormatRun, SourceText } from '@rattlebell/proof-system/proof-system';

import type { FormatResultProject } from '../resolve/format-outcome.ts';
import type { SpecBellRun } from '../testing/bell-run.ts';
import type { SpecCompilerProject, SpecProofSystem } from '../testing/proof-system.ts';

import { toLockedBuild } from '../lib/compiler-store.ts';
import { escapeAnnotationPath } from '../testing/annotation-path.ts';
import { getSpecError, getSpecValue } from '../testing/bell-result.ts';
import { runSpecBell } from '../testing/bell-run.ts';
import { SPEC_UNSUPPORTED_HOST } from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { specLockedRelease } from '../testing/compiler-release.ts';
import { drawSpecResult } from '../testing/drawn-output.ts';
import { loadPermissionBits } from '../testing/permission-bits.ts';
import { specAppLockfile, specAppManifest, specPulledAppLockfile } from '../testing/project-crates.ts';
import { createSpecProofSystem, setUpSpecCompilerProject } from '../testing/proof-system.ts';
import { fmtCommand } from './fmt.ts';
import { commands } from './index.ts';

vi.mock('../lib/project.ts', { spy: true });
vi.mock('../lib/project-files.ts', { spy: true });

// Every call stays real; a spec may look at the disk at the moment of a rename.
vi.mock('node:fs/promises', async (importOriginal) =>
{
  const actual = await importOriginal<typeof FileSystem>();

  return { ...actual, rename: vi.fn(actual.rename) };
});

const actualFileSystem = await vi.importActual<typeof FileSystem>('node:fs/promises');

const formatInput = { options: { check: false, diff: false, stdin: false }, positionals: [] };
const checkInput = { options: { check: true, diff: false, stdin: false }, positionals: [] };

const REJECTED_MESSAGE = 'expected `;`';
const UNSUPPORTED_MESSAGE = 'not formatted: unknown fixities of operators';

const lockfileWithoutKit = { ...specAppLockfile, toolchain: toLockedBuild(specLockedRelease) };

// Formats a text by taking the blanks at its start.
const formatSpecSource = (source: SourceText): FormatAnswer =>
{
  const text = Buffer.from(source.content).toString('utf8');

  if (text.startsWith('wrong'))
  {
    return { kind: 'rejected', message: REJECTED_MESSAGE, place: { line: 3, column: 1 } };
  }

  if (text.startsWith('undecodable'))
  {
    return { kind: 'rejected', message: 'the text is not UTF-8', place: null };
  }

  return text.startsWith('unknown')
    ? { kind: 'unsupported', message: UNSUPPORTED_MESSAGE }
    : { kind: 'formatted', content: Buffer.from(text.replace(/^ +/u, '')) };
};

const createFormatter = (editProject: (run: FormatRun) => Promise<void> = () => Promise.resolve()): SpecProofSystem =>
{
  return createSpecProofSystem({
    formatSources: async (run) =>
    {
      await editProject(run);

      return { success: true, value: run.sources.map(formatSpecSource) };
    },
  });
};

type SpecFormatProject = SpecCompilerProject & {
  proofSystem: SpecProofSystem;
  loadText: (path: string) => Promise<string>;
};

const setUp = async (
  params: Partial<Parameters<typeof setUpSpecCompilerProject>[0]> & {
    files?: Record<string, string>;
    stdin?: string;
  } = {},
): Promise<SpecFormatProject> =>
{
  const { files = {}, stdin, ...projectParams } = params;
  const proofSystem = params.proofSystem ?? createFormatter();
  const project = await setUpSpecCompilerProject({
    ...projectParams,
    proofSystem: proofSystem,
    loadStdin: () =>
    {
      return stdin === undefined
        ? Promise.reject(new Error('The command read stdin.'))
        : Promise.resolve(Buffer.from(stdin));
    },
  });

  await writeFolderFiles(project.projectFolderPath, files);

  return {
    ...project,
    proofSystem: proofSystem,
    loadText: (path) => readFile(join(project.projectFolderPath, path), 'utf8'),
  };
};

const runFmt = (project: SpecFormatProject, ...argv: string[]): Promise<SpecBellRun> =>
{
  return runSpecBellInContext(project.context, ['fmt', ...argv]);
};

const readFormatOutput = (text: string): FormatCommandJsonDocument =>
{
  const document: unknown = JSON.parse(text);
  const parsed = formatCommandJsonDocumentSchema.parse(document);

  expect(parsed).toEqual(document);

  return parsed;
};

const mixedFiles = {
  'src/lib.rt': '  loose',
  'src/tidy.rs': 'tidy',
  'src/wrong.rt': 'wrong',
  'specs/Lib.antt': 'unknown',
  'bins/serve/src/main.rt': ' loose',
};

describe('fmtCommand on a project', () =>
{
  it('writes the files that differ, and hands the formatter the sources of the project alone', async () =>
  {
    const project = await setUp({
      files: { ...mixedFiles, 'src/.draft.rt': '  draft', 'README.md': '  text', 'src/notes.txt': '  notes' },
    });

    const result = getSpecValue(await fmtCommand.run(formatInput, project.context));

    expect(result).toEqual({
      source: 'project',
      projectFolder: project.projectFolderPath,
      isCheck: false,
      fileCount: 5,
      changed: ['bins/serve/src/main.rt', 'src/lib.rt'],
      failed: [{ kind: 'rejected', path: 'src/wrong.rt', message: REJECTED_MESSAGE, place: { line: 3, column: 1 } }],
      skipped: [{ path: 'specs/Lib.antt', message: UNSUPPORTED_MESSAGE }],
      hasProofKit: true,
    });
    expect(await project.loadText('src/lib.rt')).toBe('loose');
    expect(await project.loadText('bins/serve/src/main.rt')).toBe('loose');
    expect(await project.loadText('src/wrong.rt')).toBe('wrong');
    expect(await project.loadText('src/.draft.rt')).toBe('  draft');
    expect(await readdir(join(project.projectFolderPath, 'src'))).toHaveLength(5);

    const [run] = project.proofSystem.formatRuns;

    expect(run?.sources.map((source) => source.language)).toEqual(['rattle', 'antt', 'rattle', 'rattle', 'rattle']);
    expect(run?.toolchain.folderPath).toBe(project.compilers.getFolderPath(specLockedRelease));
    expect(project.reportedEvents).toEqual([{ kind: 'activity', label: 'Formatting 5 files', progress: null }]);
  });

  it('formats the internal crates of the project, and no package below crates/', async () =>
  {
    const project = await setUp({
      files: {
        'src/lib.rt': ' loose',
        'crates/codec/src/lib.rt': ' loose',
        'crates/codec/proofs/Lib.antt': 'unknown',
        'crates/tool/rattlebell.json': '{}',
        'crates/tool/src/lib.rt': ' loose',
      },
    });

    expect(getSpecValue(await fmtCommand.run(formatInput, project.context))).toMatchObject({
      fileCount: 3,
      changed: ['crates/codec/src/lib.rt', 'src/lib.rt'],
      skipped: [{ path: 'crates/codec/proofs/Lib.antt' }],
    });
    expect(await project.loadText('crates/codec/src/lib.rt')).toBe('loose');
    expect(await project.loadText('crates/tool/src/lib.rt')).toBe(' loose');
  });

  it('works in a new folder of the store, and deletes it', async () =>
  {
    const project = await setUp({ files: { 'src/lib.rt': 'tidy' } });
    const storeFolderPath = project.context.store.rootFolderPath;

    getSpecValue(await fmtCommand.run(formatInput, project.context));

    const workFolderPath = project.proofSystem.formatRuns[0]?.workFolderPath ?? '';

    expect(workFolderPath.startsWith(join(storeFolderPath, '.format-'))).toBe(true);
    expect((await readdir(storeFolderPath)).filter((name) => name.startsWith('.format-'))).toEqual([]);
  });

  it('creates a store that is missing', async () =>
  {
    const project = await setUp({ files: { 'src/lib.rt': ' loose' } });
    await rm(project.context.store.rootFolderPath, { recursive: true, force: true });

    expect(getSpecValue(await fmtCommand.run(formatInput, project.context))).toMatchObject({ changed: ['src/lib.rt'] });
  });

  it('writes nothing with --check, and lists the same files', async () =>
  {
    const project = await setUp({ files: mixedFiles });

    expect(getSpecValue(await fmtCommand.run(checkInput, project.context))).toMatchObject({
      isCheck: true,
      changed: ['bins/serve/src/main.rt', 'src/lib.rt'],
    });
    expect(await project.loadText('src/lib.rt')).toBe('  loose');
  });

  it('annotates rejected files and the first difference in each source, leaving the skipped files as warnings', async () =>
  {
    const project = await setUp({ files: { ...mixedFiles, 'src/binary.rt': 'undecodable' } });
    const result = getSpecValue(await fmtCommand.run(checkInput, project.context));
    const folder = project.projectFolderPath;

    expect(fmtCommand.annotations?.(result)).toEqual([
      { level: 'error', title: 'Formatter refused src/binary.rt', message: 'the text is not UTF-8' },
      {
        level: 'error',
        title: 'Formatter refused src/wrong.rt',
        message: REJECTED_MESSAGE,
        place: { filePath: join(folder, 'src/wrong.rt'), line: 3, column: 1 },
      },
      ...['bins/serve/src/main.rt', 'src/lib.rt'].map((path) => ({
        level: 'error',
        title: 'File needs formatting',
        message: 'Run `bell fmt` to format the project.',
        place: { filePath: join(folder, path), line: 1, column: 1 },
      })),
      { level: 'warning', title: 'Formatter skipped specs/Lib.antt', message: UNSUPPORTED_MESSAGE },
    ]);

    expect(fmtCommand.annotations?.(getSpecValue(await fmtCommand.run(formatInput, project.context)))).toEqual([]);
    expect(fmtCommand.annotations?.({ source: 'stdin', isCheck: true, isChanged: true, text: 'a' })).toEqual([]);
  });

  it.each(['--check', '--diff'])('keeps the stdout of %s intact when a job reads annotations', async (mode) =>
  {
    const path = 'src/a,b.rt';
    const project = await setUp({ files: { [path]: '  loose\n' } });
    const run = (format: string) =>
      runSpecBell({
        argv: ['fmt', mode, format],
        env: { GITHUB_ACTIONS: 'true' },
        commandEntries: commands,
        buildContext: ({ report }) => Promise.resolve({ success: true, value: { ...project.context, report: report } }),
      });
    const text = await run('--plain');

    expect(text.exitStatus).toBe(2);
    expect(text.stdout).toBe((await runFmt(project, mode, '--plain')).stdout);
    const file = escapeAnnotationPath(join(project.projectFolderPath, path));
    expect(text.stderr).toContain(`::error file=${file},line=1,col=1,title=File needs formatting::`);

    const json = await run('--json');
    expect(json.exitStatus).toBe(2);
    expect(json.stderr).not.toContain('::error');
    expect(readFormatOutput(json.stdout)).toMatchObject({
      ok: true,
      result: {
        projectFolder: project.projectFolderPath,
        changed: [path],
        firstDifferences: [{ path: path, line: 1 }],
      },
    });
    expect(await project.loadText(path)).toBe('  loose\n');
  });

  it('prints the changes of each file as a diff and leaves the sources alone', async () =>
  {
    const project = await setUp({
      files: { 'src/lib.rt': '  loose\n', 'src/tidy.rt': 'tidy\n', 'bins/serve/src/main.rt': ' loose\n' },
    });
    const patch = '--- a/bins/serve/src/main.rt\n+++ b/bins/serve/src/main.rt\n@@ -1 +1 @@\n- loose\n+loose\n'
      + '--- a/src/lib.rt\n+++ b/src/lib.rt\n@@ -1 +1 @@\n-  loose\n+loose\n';
    const plain = await runFmt(project, '--diff', '--plain');

    expect(plain.stdout).toBe(patch);
    expect(plain.exitStatus).toBe(2);
    const json = await runFmt(project, '--diff', '--check', '--json');
    expect(json.exitStatus).toBe(2);
    expect(readFormatOutput(json.stdout)).toMatchObject({
      ok: true,
      result: { isCheck: true, changed: ['bins/serve/src/main.rt', 'src/lib.rt'], diff: patch },
    });
    expect(await project.loadText('src/lib.rt')).toBe('  loose\n');
    expect(await project.loadText('bins/serve/src/main.rt')).toBe(' loose\n');
  });

  it('keeps messages of failed and skipped files out of the patch', async () =>
  {
    const project = await setUp({ files: mixedFiles });
    const run = await runFmt(project, '--diff', '--plain');

    expect(run.exitStatus).toBe(1);
    expect(run.stdout).toContain('--- a/src/lib.rt');
    expect(run.stdout).not.toContain('wrong.rt');
    expect(run.stdout).not.toContain('Lib.antt');
    expect(run.stderr).toContain('src/wrong.rt');
    expect(run.stderr).toContain('specs/Lib.antt');
    expect(await project.loadText('src/lib.rt')).toBe('  loose');
  });

  it('prints an empty diff where every file is formatted', async () =>
  {
    const project = await setUp({ files: { 'src/lib.rt': 'tidy\n' } });
    const run = await runFmt(project, '--diff', '--plain');
    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toBe('');
    expect(readFormatOutput((await runFmt(project, '--diff', '--json')).stdout)).toMatchObject({
      ok: true,
      result: { isCheck: true, changed: [], diff: '' },
    });
  });

  it('keeps the mode of a file it writes', async () =>
  {
    const project = await setUp({ files: { 'src/lib.rt': ' loose' } });
    const filePath = join(project.projectFolderPath, 'src/lib.rt');
    await chmod(filePath, 0o777);

    getSpecValue(await fmtCommand.run(formatInput, project.context));

    expect(await project.loadText('src/lib.rt')).toBe('loose');
    expect(await loadPermissionBits(filePath)).toBe(toSystemFileMode(0o777));
  });

  it('keeps a second hard link of a file it writes', async () =>
  {
    const project = await setUp({ files: { 'src/lib.rt': ' loose' } });
    await link(join(project.projectFolderPath, 'src/lib.rt'), join(project.projectFolderPath, 'linked.rt'));

    expect(getSpecValue(await fmtCommand.run(formatInput, project.context))).toMatchObject({ changed: ['src/lib.rt'] });

    expect(await project.loadText('src/lib.rt')).toBe('loose');
    expect(await project.loadText('linked.rt')).toBe('loose');
    expect(await readdir(join(project.projectFolderPath, 'src'))).toEqual(['lib.rt']);
  });

  it.skipIf(process.getuid?.() !== 0)('keeps the owner and the group of a file of another user', async () =>
  {
    const project = await setUp({ files: { 'src/lib.rt': ' loose' } });
    const filePath = join(project.projectFolderPath, 'src/lib.rt');
    await chown(filePath, 1000, 1000);

    getSpecValue(await fmtCommand.run(formatInput, project.context));

    expect(await project.loadText('src/lib.rt')).toBe('loose');
    expect(await stat(filePath)).toMatchObject({ uid: 1000, gid: 1000 });
  });

  it('shows a command that lists the sources no other file while it replaces one, and leaves none', async () =>
  {
    const project = await setUp({ files: { 'src/lib.rt': ' loose' } });
    const listedPaths: string[][] = [];
    vi.mocked(rename).mockImplementationOnce(async (sourcePath, targetPath) =>
    {
      listedPaths.push(await findSourceFolderFilePaths(project.projectFolderPath));
      await actualFileSystem.rename(sourcePath, targetPath);
    });

    getSpecValue(await fmtCommand.run(formatInput, project.context));

    expect(listedPaths).toEqual([['src/lib.rt']]);
    expect(await project.loadText('src/lib.rt')).toBe('loose');
    expect(await readdir(join(project.projectFolderPath, 'src'))).toEqual(['lib.rt']);
  });

  it('takes a file that another writer formatted meanwhile as done', async () =>
  {
    let folderPath = '';
    const project = await setUp({
      files: { 'src/lib.rt': ' loose' },
      proofSystem: createFormatter(() => writeFile(join(folderPath, 'src/lib.rt'), 'loose')),
    });
    folderPath = project.projectFolderPath;

    const result = getSpecValue(await fmtCommand.run(formatInput, project.context));

    expect(result).toMatchObject({ fileCount: 1, changed: [], failed: [] });
    expect(fmtCommand.exitStatus?.(result)).toBe(0);
  });

  it('leaves a file that changed, went, or became a link while the formatter worked', async () =>
  {
    let folderPath = '';
    const project = await setUp({
      files: { 'src/a.rt': ' a', 'src/b.rt': ' b', 'src/c.rt': ' c', 'src/d.rt': ' d', 'other.rt': ' c' },
      proofSystem: createFormatter(async () =>
      {
        await writeFile(join(folderPath, 'src/a.rt'), ' edited');
        await rm(join(folderPath, 'src/b.rt'));
        await rm(join(folderPath, 'src/c.rt'));
        await symlink('../other.rt', join(folderPath, 'src/c.rt'));
      }),
    });
    folderPath = project.projectFolderPath;

    const result = getSpecValue(await fmtCommand.run(formatInput, project.context));

    expect(result).toMatchObject({
      changed: ['src/d.rt'],
      failed: ['src/a.rt', 'src/b.rt', 'src/c.rt'].map((path) => ({ kind: 'changed-meanwhile', path: path })),
    });
    expect(fmtCommand.exitStatus?.(result)).toBe(1);
    expect(await project.loadText('src/a.rt')).toBe(' edited');
    expect(await project.loadText('other.rt')).toBe(' c');
    expect(await readdir(join(folderPath, 'src'))).toEqual(['a.rt', 'c.rt', 'd.rt']);
  });

  it('starts no formatter for a project without a source', async () =>
  {
    const project = await setUp();

    const result = getSpecValue(await fmtCommand.run(checkInput, project.context));

    expect(result).toMatchObject({ fileCount: 0, changed: [], failed: [], skipped: [] });
    expect(fmtCommand.exitStatus?.(result)).toBe(0);
    expect(project.proofSystem.formatRuns).toEqual([]);
    expect(project.reportedEvents).toEqual([]);
  });

  it('writes nothing after an error of the formatter, and shows the lines it held back', async () =>
  {
    const error = { code: 'format-failed' as const, message: 'The formatter was killed.', fix: 'Run it again.' };
    const project = await setUp({
      files: { 'src/lib.rt': ' loose' },
      proofSystem: createSpecProofSystem({
        formatSources: (run) =>
        {
          run.reportLine('a routine line', true);

          return Promise.resolve({ success: false, error: error });
        },
      }),
    });

    expect(await fmtCommand.run(formatInput, project.context)).toEqual({ success: false, error: error });
    expect(await project.loadText('src/lib.rt')).toBe(' loose');
    expect(project.reportedEvents).toContainEqual({
      kind: 'compiler-output',
      stream: 'stderr',
      line: 'a routine line',
    });
  });

  // Windows answers ENOENT for a path through a link to itself, so there it counts as a missing entry.
  it.skipIf(process.platform === 'win32')(
    'answers file-system-failed for a file it cannot write, and keeps those written before',
    async () =>
    {
      let folderPath = '';
      const project = await setUp({
        files: { 'bins/one/src/main.rt': ' first', 'specs/z.antt': ' z', 'src/a.rt': ' a', 'src/b.rt': ' b' },
        proofSystem: createFormatter(async () =>
        {
          // A link to itself on the way fails for each user, also for root, whom no mode stops.
          await rm(join(folderPath, 'src/b.rt'));
          await rm(join(folderPath, 'specs'), { recursive: true });
          await symlink('specs', join(folderPath, 'specs'));
        }),
      });
      folderPath = project.projectFolderPath;

      expect(getSpecError(await fmtCommand.run(formatInput, project.context))).toMatchObject({
        code: 'file-system-failed',
        message: expect.stringContaining('specs/z.antt') as unknown,
      });
      expect(await project.loadText('bins/one/src/main.rt')).toBe('first');
      expect(await project.loadText('src/a.rt')).toBe(' a');
    },
  );

  it('formats a project whose install is stale', async () =>
  {
    const project = await setUp({
      files: { 'src/lib.rt': ' loose' },
      lockfile: specPulledAppLockfile,
      installedLockfile: specAppLockfile,
    });

    expect(getSpecValue(await fmtCommand.run(formatInput, project.context))).toMatchObject({ changed: ['src/lib.rt'] });
  });
});

describe('fmtCommand on stdin', () =>
{
  it('uses the given name in a diff of stdin without reading a source file', async () =>
  {
    const project = await setUp({ stdin: ' a\n' });
    const patch = '--- a/src/other.rt\n+++ b/src/other.rt\n@@ -1 +1 @@\n- a\n+a\n';
    const run = await runFmt(project, '--stdin', 'src/other.rt', '--diff');
    expect(run).toEqual({ exitStatus: 2, stdout: patch, stderr: '' });
    const json = await runFmt(project, '--diff', '--stdin', 'src/other.rt', '--json');
    expect(readFormatOutput(json.stdout)).toEqual({
      ok: true,
      result: { source: 'stdin', isCheck: true, isChanged: true, text: 'a\n', diff: patch },
    });
    expect((await runFmt(project, '--diff', '--stdin')).stdout).toContain('--- a/stdin\n+++ b/stdin\n');
  });

  it.each([
    { argv: [], language: 'rattle' },
    { argv: ['src/lib.rt'], language: 'rattle' },
    { argv: ['/nowhere/lib.rs'], language: 'rattle' },
    { argv: ['specs/Lib.antt'], language: 'antt' },
  ])('prints the text alone, byte for byte, for $argv', async (testCase) =>
  {
    const project = await setUp({ stdin: '  \ufeffa\r\n\n\tb\x07\r\n', files: { 'src/lib.rt': ' loose' } });

    const run = await runFmt(project, '--stdin', ...testCase.argv);

    expect(run).toEqual({ exitStatus: 0, stdout: '\ufeffa\r\n\n\tb\x07\r\n', stderr: '' });
    expect(project.proofSystem.formatRuns[0]?.sources.map((source) => source.language)).toEqual([testCase.language]);
    expect(await project.loadText('src/lib.rt')).toBe(' loose');
  });

  it.each([
    { stdin: ' a\n', isChanged: true, exitStatus: 2 },
    { stdin: 'a\n', isChanged: false, exitStatus: 0 },
  ])('prints nothing with --check and exits with $exitStatus where the change is $isChanged', async (testCase) =>
  {
    const project = await setUp({ stdin: testCase.stdin });

    expect(await runFmt(project, '--stdin', '--check')).toEqual({
      exitStatus: testCase.exitStatus,
      stdout: '',
      stderr: '',
    });

    const json = await runFmt(project, '--stdin', '--check', '--json');

    expect(json.exitStatus).toBe(testCase.exitStatus);
    expect(readFormatOutput(json.stdout)).toEqual({
      ok: true,
      result: { source: 'stdin', isCheck: true, isChanged: testCase.isChanged, text: 'a\n' },
    });
  });

  it.each([
    {
      stdin: 'wrong',
      argv: ['src/lib.rt'],
      message: 'The formatter refuses the text: src/lib.rt:3:1: expected `;`',
      fix: 'Fix the text at the place the message names, then run `bell fmt --stdin` on it again.',
    },
    {
      stdin: 'undecodable',
      argv: ['--check'],
      message: 'The formatter refuses the text: stdin: the text is not UTF-8',
      fix: 'Fix what the message names, then run `bell fmt --stdin` on it again.',
    },
    {
      stdin: 'unknown',
      argv: ['Lib.antt'],
      message: `The formatter cannot format the text: Lib.antt: ${UNSUPPORTED_MESSAGE}`,
      fix: 'Leave the text as it is: the formatter of the pinned toolchain lacks what the message names.',
    },
  ])('ends with format-failed for the text "$stdin" and prints no text', async (testCase) =>
  {
    const project = await setUp({ stdin: testCase.stdin });

    const run = await runFmt(project, '--json', '--stdin', ...testCase.argv);

    expect(run.exitStatus).toBe(1);
    expect(readFormatOutput(run.stdout)).toEqual({
      ok: false,
      error: { code: 'format-failed', message: testCase.message, fix: testCase.fix },
    });
    expect((await runFmt(project, '--stdin', ...testCase.argv)).stdout).toBe('');
  });

  it('names the proof kit for a text that may need it', async () =>
  {
    const project = await setUp({ stdin: 'unknown', lockfile: lockfileWithoutKit });

    const outcome = await fmtCommand.run(
      { options: { check: false, diff: false, stdin: true }, positionals: ['Lib.antt'] },
      project.context,
    );

    expect(getSpecError(outcome).fix).toBe(
      `Run \`bell toolchain install --proof-kit\` in ${project.projectFolderPath}, since the formatter knows more operators with the proof kit, then run \`bell fmt --stdin\` on the text again.`,
    );
  });
});

describe('the faults of fmtCommand', () =>
{
  it.each([
    {
      argv: ['src/lib.rt'],
      message:
        'bell fmt formats every source of the project and takes a file name only with --stdin, but got "src/lib.rt".',
    },
    {
      argv: ['--stdin', 'a.rt', 'b.rt'],
      message: 'bell fmt --stdin takes one file name at most, but got "a.rt b.rt".',
    },
    {
      argv: ['--stdin', 'notes.txt'],
      message: 'bell fmt --stdin takes the name of a file that ends with .rt, .rs, or .antt, but got "notes.txt".',
    },
  ])('refuses the arguments $argv before the project and stdin', async (testCase) =>
  {
    const project = await setUp({ projectManifest: { ...specAppManifest, rattle: null } });

    const run = await runFmt(project, '--json', ...testCase.argv);

    expect(run.exitStatus).toBe(1);
    expect(readFormatOutput(run.stdout)).toMatchObject({
      ok: false,
      error: {
        code: 'invalid-request',
        message: testCase.message,
        fix: expect.stringContaining('bell fmt [--check] [--diff] [--stdin [<file>]]') as unknown,
      },
    });
  });

  it.each([{ argv: [] }, { argv: ['--stdin'] }])(
    'names a missing pin before the machine, and the machine before it reads a text, for $argv',
    async (testCase) =>
    {
      const input = { options: { check: false, diff: false, stdin: testCase.argv.length > 0 }, positionals: [] };
      const unpinned = await setUp({
        projectManifest: { ...specAppManifest, rattle: null },
        host: SPEC_UNSUPPORTED_HOST,
      });

      expect(getSpecError(await fmtCommand.run(input, unpinned.context)).code).toBe('toolchain-not-pinned');

      const pinned = await setUp({ host: SPEC_UNSUPPORTED_HOST });

      expect(getSpecError(await fmtCommand.run(input, pinned.context)).code).toBe('host-unsupported');
      expect(pinned.proofSystem.starts).toEqual([]);
    },
  );
});

describe('the output of fmtCommand', () =>
{
  const formatted: FormatResultProject = {
    source: 'project',
    projectFolder: '/project',
    isCheck: false,
    fileCount: 5,
    changed: [],
    failed: [],
    skipped: [],
    hasProofKit: true,
  };

  it('says that every file is formatted', () =>
  {
    expect(drawSpecResult(fmtCommand, formatted)).toEqual({
      person: `
  ✓ Every file is formatted   5 files
`,
      plain: 'Every file is formatted  5 files\n',
    });
  });

  it('says that there is nothing to format', () =>
  {
    expect(drawSpecResult(fmtCommand, { ...formatted, fileCount: 0 }).plain).toBe(
      'Nothing to format\n  The project holds no Rattle and no AnTT source\n',
    );
  });

  it('lists the files it formatted', () =>
  {
    const result = { ...formatted, changed: ['src/a.rt', 'src/b.rt'] };

    expect(drawSpecResult(fmtCommand, result)).toEqual({
      person: `
  ✓ Formatted 2 of 5 files
    src/a.rt
    src/b.rt
`,
      plain: `Formatted 2 of 5 files
  src/a.rt
  src/b.rt
`,
    });
  });

  it('lists the files a check finds, with the command that formats them', () =>
  {
    expect(drawSpecResult(fmtCommand, { ...formatted, isCheck: true, changed: ['src/a.rt'] })).toEqual({
      person: `
  ✗ 1 of 5 files is not formatted
    src/a.rt

  Next   b fmt   format what is left
`,
      plain: `1 of 5 files is not formatted
  src/a.rt
`,
    });
  });

  it('names each refused, changed, and skipped file, and the proof kit where it is missing', () =>
  {
    const result: FormatResultProject = {
      ...formatted,
      failed: [
        { kind: 'changed-meanwhile', path: 'src/a.rt' },
        { kind: 'rejected', path: 'src/b.rt', message: 'expected `;`\nfound `}`', place: { line: 3, column: 1 } },
        { kind: 'rejected', path: 'src/c.rt', message: 'mixed line ends', place: null },
      ],
      skipped: [{ path: 'specs/Lib.antt', message: UNSUPPORTED_MESSAGE }],
      hasProofKit: false,
    };

    expect(drawSpecResult(fmtCommand, result)).toEqual({
      person: `
  ✓ 1 of 5 files is formatted

  ✗ The formatter refuses 2 files
    src/b.rt:3:1: expected \`;\`
        found \`}\`
    src/c.rt: mixed line ends

  ▲ 1 file changed meanwhile, so another run has to format it
    src/a.rt

  ▲ The formatter skips 1 file
    specs/Lib.antt: not formatted: unknown fixities of operators
    The proof kit of the toolchain may help: run b toolchain install --proof-kit

  Next   b fmt   format what is left
`,
      plain: `1 of 5 files is formatted
The formatter refuses 2 files
  src/b.rt:3:1: expected \`;\`
      found \`}\`
  src/c.rt: mixed line ends
warning  1 file changed meanwhile, so another run has to format it
  src/a.rt
warning  The formatter skips 1 file
  specs/Lib.antt: not formatted: unknown fixities of operators
  The proof kit of the toolchain may help: run \`bell toolchain install --proof-kit\`
`,
    });
    expect(drawSpecResult(fmtCommand, { ...result, hasProofKit: true }).plain).not.toContain('--proof-kit');
  });

  it('claims no formatted file where there is none', () =>
  {
    const result: FormatResultProject = {
      ...formatted,
      fileCount: 1,
      failed: [{ kind: 'rejected', path: 'src/a.rt', message: 'expected `;`', place: null }],
    };

    expect(drawSpecResult(fmtCommand, result).plain).toBe('The formatter refuses 1 file\n  src/a.rt: expected `;`\n');
  });

  it('lets no path and no message steer the terminal or forge a line', () =>
  {
    const path = 'src/a\n\u202e\x1b[2Jb.rt';
    const result: FormatResultProject = {
      ...formatted,
      fileCount: 3,
      changed: [path],
      failed: [{ kind: 'rejected', path: path, message: 'bad\u202e\rEvery file', place: { line: 1, column: 1 } }],
      skipped: [{ path: path, message: 'x' }],
    };

    expect(drawSpecResult(fmtCommand, result).plain).toBe(`Formatted 1 of 3 files
  src/a [2Jb.rt
The formatter refuses 1 file
  src/a [2Jb.rt:1:1: bad
      Every file
warning  The formatter skips 1 file
  src/a [2Jb.rt: x
`);
  });

  it('exits with the status of the outcome, and gives it whole with --json', async () =>
  {
    const project = await setUp({ files: { 'src/lib.rt': ' loose' } });

    const run = await runFmt(project, '--check', '--json');

    expect(run.exitStatus).toBe(2);
    expect(readFormatOutput(run.stdout)).toEqual({
      ok: true,
      result: {
        ...formatted,
        projectFolder: project.projectFolderPath,
        isCheck: true,
        fileCount: 1,
        changed: ['src/lib.rt'],
        firstDifferences: [{ path: 'src/lib.rt', line: 1 }],
      },
    });
    expect((await runFmt(project)).exitStatus).toBe(0);
    expect((await runFmt(project, '--check')).exitStatus).toBe(0);
  });
});
