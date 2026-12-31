import { chmod, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CommandJsonDocument } from '@rattlebell/contract/command-json';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { skipWithoutPosixShell } from '@rattlebell/child-process/program.fixtures';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import {
  buildSpecProgramCheck,
  buildSpecServedProgram,
  buildSpecWithheldProgram,
} from '@rattlebell/contract/package-document.fixtures';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { SpecProgramFile } from '../testing/published-programs.ts';

import { getSpecValue } from '../testing/bell-result.ts';
import {
  buildSpecPerson,
  listSpecNoticeTexts,
  SPEC_CONTAINER_HOST,
  SPEC_INTEL_MAC_HOST,
  SPEC_MAC_HOST,
  SPEC_SUPPORTED_HOST,
  SPEC_WINDOWS_HOST,
} from '../testing/command-context.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { createSpecLocalCompiler, SPEC_LOCAL_COMMIT } from '../testing/local-compiler.ts';
import { setUpSpecMacPackage } from '../testing/mac-build.ts';
import { specOfflineRun } from '../testing/offline-run.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import {
  answerSpecPackage,
  buildSpecProgramFile,
  buildSpecWaitingFixContent,
  buildSpecYoungFixContent,
  listSpecFileRequests,
  listSpecOptionWords,
  setUpSpecDockerPackage,
  setUpSpecPublishedPackage,
  SPEC_WAITING_FIX_LINE,
  SPEC_YANK,
  SPEC_YOUNG_FIELDS,
  SPEC_YOUNG_FIX_LINE,
  specWaitingFix,
  specYoungFix,
} from '../testing/published-programs.ts';
import { compilerImage } from '../toolchain/compiler-image.ts';
import { xCommand } from './x.ts';

const buildScriptFile = (name: string, script: string): SpecProgramFile =>
{
  return buildSpecProgramFile(name, `#!/bin/sh\n${script}\n`);
};

// The texts of a run that names no registry; the requests still go to the one of the spec.
const atDefaultRegistry = (context: CommandContext): CommandContext =>
{
  return { ...context, registryUrl: DEFAULT_REGISTRY_URL };
};

type SpecJsonRun = {
  exitStatus: number;
  document: CommandJsonDocument;
  events: CommandEvent[];
  // What the program wrote to its stdout.
  programLines: string[];
};

const parseJsonLines = (text: string): unknown[] =>
{
  return text.split('\n').filter((line) => line !== '').map((line): unknown => JSON.parse(line));
};

const runJsonX = async (context: CommandContext, xArguments: string[]): Promise<SpecJsonRun> =>
{
  const run = await runSpecBellInContext(context, ['--json', 'x', ...xArguments]);
  // bell writes each event as it stands, and its outcome as the one line of stdout.
  const events = parseJsonLines(run.stderr) as CommandEvent[];
  const [document, ...furtherLines] = parseJsonLines(run.stdout) as CommandJsonDocument[];

  if (document === undefined || furtherLines.length > 0)
  {
    throw new Error(`bell wrote more or less than its outcome to stdout: ${run.stdout}`);
  }

  return {
    exitStatus: run.exitStatus,
    document: document,
    events: events,
    programLines: events.flatMap((event) =>
    {
      return event.kind === 'program-output' && event.stream === 'stdout' ? [event.line] : [];
    }),
  };
};

describe('bell x', () =>
{
  it('runs the only program in the folder the person stands in, and answers its exit status', async () =>
  {
    skipWithoutPosixShell();

    const file = buildScriptFile('serve', 'pwd; exit 3');
    const published = await setUpSpecPublishedPackage({ files: [file] });

    const run = await runJsonX(published.context, ['--yes', '@acme/http']);

    expect(run.exitStatus).toBe(3);
    expect(run.programLines).toEqual([published.context.cwd]);
    expect(run.document).toEqual({
      ok: true,
      result: {
        name: 'acme__http',
        version: '1.2.0',
        youngVersions: [],
        youngFixes: [],
        waitingFixes: [],
        program: 'serve',
        target: 'x86_64-linux',
        route: 'native',
        origin: 'proved',
        integrity: file.integrity,
        path: join(published.programsFolderPath, integrityToHexDigest(file.integrity), 'serve'),
        exitStatus: 3,
      },
    });
  });

  it('hands the program every argument behind the package unread', async () =>
  {
    skipWithoutPosixShell();

    const published = await setUpSpecPublishedPackage({ files: [buildScriptFile('http', 'printf "%s\\n" "$@"')] });
    const programArguments = ['--help', '--', '--yes', '--json', 'a b', '', '--bin=other', '--'];

    const run = await runJsonX(published.context, ['--yes', 'acme__http@1.2.0', ...programArguments]);

    expect(run.exitStatus).toBe(0);
    expect(run.programLines).toEqual(programArguments);
  });

  it('runs the program --bin names, and without it the one named like the package', async () =>
  {
    skipWithoutPosixShell();

    const published = await setUpSpecPublishedPackage({
      files: [buildScriptFile('http', 'echo http'), buildScriptFile('migrate', 'echo migrate')],
    });

    expect((await runJsonX(published.context, ['--yes', 'acme__http'])).programLines).toEqual(['http']);
    expect((await runJsonX(published.context, ['--yes', '--bin', 'migrate', 'acme__http'])).programLines)
      .toEqual(['migrate']);
  });

  it.each([
    {
      title: 'several programs of which none is named like the package',
      xArguments: ['--yes', 'acme__http'],
      error: {
        code: 'invalid-request',
        message: '@acme/http 1.2.0 has several programs, and none is named like it: migrate, serve.',
        fix: 'Name the one to run, such as `bell x --bin migrate --yes @acme/http`.',
      },
    },
    {
      title: 'the same programs of a version the call names, which the fix keeps with every option',
      xArguments: ['--target', 'x86_64-linux', '--allow-young', 'acme__http@1.2.0'],
      error: {
        code: 'invalid-request',
        message: '@acme/http 1.2.0 has several programs, and none is named like it: migrate, serve.',
        fix:
          'Name the one to run, such as `bell x --allow-young --bin migrate --target x86_64-linux @acme/http@1.2.0`.',
      },
    },
    {
      title: 'a mistyped program, whose arguments it keeps to itself',
      xArguments: ['--yes', '--bin', 'serv', 'acme__http', '--password', 'spec-secret'],
      error: {
        code: 'program-not-found',
        message: '@acme/http 1.2.0 has no program "serv". It has migrate, serve.',
        fix: 'Run `bell x --bin serve --yes @acme/http`, the closest name, with the same arguments.',
      },
    },
    {
      title: 'a call without a package',
      xArguments: ['--yes'],
      error: {
        code: 'invalid-request',
        message:
          'The command takes exactly one package as <name>[@<version>], and got none; the usage is `bell x [--allow-young] [--bin <program>] [--target <target> [--compiler <folder>]] [--yes] <name>[@<version>] [<argument>...]`.',
        fix:
          'Run `bell x [--allow-young] [--bin <program>] [--target <target> [--compiler <folder>]] [--yes] <name>[@<version>] [<argument>...]` with one package, written as @acme/http or, for one exact version, as @acme/http@1.2.0.',
      },
    },
  ])('refuses $title', async (testCase) =>
  {
    const published = await setUpSpecPublishedPackage({
      files: [buildScriptFile('migrate', 'echo migrate'), buildScriptFile('serve', 'echo serve')],
    });

    const run = await runJsonX(atDefaultRegistry(published.context), testCase.xArguments);

    expect(run.document).toEqual({ ok: false, error: testCase.error });
    expect(run.exitStatus).toBe(1);
    expect(listSpecFileRequests(published.registry)).toEqual([]);
  });

  // Copied as it stands, the call would else take the package of the same name from the default registry.
  it('names a registry that is not the default one in each call it suggests', async () =>
  {
    const published = await setUpSpecPublishedPackage({
      files: [buildScriptFile('migrate', 'echo migrate'), buildScriptFile('serve', 'echo serve')],
    });

    const unnamed = await runJsonX(published.context, ['--yes', 'acme__http']);
    const unconfirmed = await runJsonX(published.context, ['--bin', 'serve', 'acme__http@1.2.0']);

    expect(unnamed.document).toMatchObject({
      ok: false,
      error: {
        code: 'invalid-request',
        fix:
          `Name the one to run, such as \`bell x --bin migrate --yes --registry ${published.registry.url} @acme/http\`.`,
      },
    });
    expect(unconfirmed.document).toMatchObject({
      ok: false,
      error: {
        code: 'confirmation-required',
        fix: expect.stringContaining(
          `as in \`bell x --bin serve --yes --registry ${published.registry.url} @acme/http@1.2.0\`.`,
        ) as string,
      },
    });
  });

  it.each([
    { xArguments: ['acme__http'], confirmedCall: 'bell x --yes @acme/http' },
    { xArguments: ['acme__http@1.2.0', 'notes.txt'], confirmedCall: 'bell x --yes @acme/http@1.2.0' },
    { xArguments: ['--bin', 'migrate', 'acme__http'], confirmedCall: 'bell x --bin migrate --yes @acme/http' },
    {
      xArguments: ['--bin', 'migrate', 'acme__http@1.2.0'],
      confirmedCall: 'bell x --bin migrate --yes @acme/http@1.2.0',
    },
    {
      xArguments: ['--target', 'x86_64-linux', '--allow-young', 'acme__http'],
      confirmedCall: 'bell x --allow-young --target x86_64-linux --yes @acme/http',
    },
  ])('downloads and starts nothing under --json while nobody agreed, and names $confirmedCall', async (testCase) =>
  {
    const published = await setUpSpecPublishedPackage({
      files: [buildScriptFile('http', 'echo http'), buildScriptFile('migrate', 'echo migrate')],
    });

    const run = await runJsonX(atDefaultRegistry(published.context), testCase.xArguments);

    expect(run.document).toMatchObject({
      ok: false,
      error: {
        code: 'confirmation-required',
        fix: expect.stringContaining(`as in \`${testCase.confirmedCall}\`.`) as string,
      },
    });
    expect(run.programLines).toEqual([]);
    expect(listSpecFileRequests(published.registry)).toEqual([]);
  });

  it('starts no stored file that changed since the last run', async () =>
  {
    const file = buildScriptFile('http', 'echo http');
    const published = await setUpSpecPublishedPackage({ files: [file] });
    const filePath = join(published.programsFolderPath, integrityToHexDigest(file.integrity), 'http');

    await runJsonX(published.context, ['--yes', 'acme__http']);
    await chmod(filePath, 0o755);
    await writeFile(filePath, '#!/bin/sh\necho changed\n');

    const run = await runJsonX(published.context, ['--yes', 'acme__http']);

    expect(run.document).toMatchObject({ ok: false, error: { code: 'integrity-mismatch' } });
    expect(run.programLines).toEqual([]);
    expect(await readFile(filePath, 'utf8')).toBe('#!/bin/sh\necho changed\n');
    expect(listSpecFileRequests(published.registry)).toHaveLength(1);
  });

  it('answers 128 plus the signal that ended the program', async () =>
  {
    skipWithoutPosixShell();

    const published = await setUpSpecPublishedPackage({ files: [buildScriptFile('http', 'kill -TERM $$')] });

    expect((await runJsonX(published.context, ['--yes', 'acme__http'])).exitStatus).toBe(143);
  });

  it('names the machine a file needs that the system does not start', async () =>
  {
    // Not a file of no known format: the C library starts that one with /bin/sh, so it never fails to start.
    const published = await setUpSpecPublishedPackage({ files: [buildSpecProgramFile('http', '#!/nowhere/sh\n')] });

    const run = await runJsonX(published.context, ['--yes', 'acme__http']);

    expect(run.exitStatus).toBe(1);
    expect(run.document).toMatchObject({
      ok: false,
      error: { code: 'host-unsupported', fix: expect.stringContaining('an x86-64 Linux with glibc') as string },
    });
  });

  it('writes nothing of its own to stdout without --json, and hands the program no variable of bell', async () =>
  {
    skipWithoutPosixShell();

    const published = await setUpSpecPublishedPackage({
      files: [buildScriptFile('http', 'env > seen')],
      env: { PATH: '/usr/bin:/bin', PORT: '8000', RATTLEBELL_TOKEN: 'bell_ci_spec' },
    });

    const run = await runSpecBellInContext(published.context, ['x', '--yes', 'acme__http']);
    const seenText = await readFile(join(published.context.cwd, 'seen'), 'utf8');

    expect(run).toMatchObject({ exitStatus: 0, stdout: '' });
    expect(run.stderr).toMatch(/^Resolving @acme\/http\nDownloading http of @acme\/http 1\.2\.0, \d+ bytes\n$/u);
    expect(seenText).toContain('PORT=8000');
    expect(seenText).not.toContain('RATTLEBELL_');
    expect(await readdir(published.context.cwd)).toEqual(['seen']);
  });

  it('builds a published program with a local Mac compiler without requesting a toolchain', async () =>
  {
    skipWithoutPosixShell();
    const { context, proofSystem, published } = await setUpSpecMacPackage({
      file: buildScriptFile('http', 'echo served'),
      builtText: '#!/bin/sh\necho "built $*"\nexit 17\n',
    });
    const compiler = await createSpecLocalCompiler();
    const args = ['--target', 'aarch64-darwin', '--compiler', relative(context.cwd, compiler), '--yes', 'acme__http'];

    const online = await runJsonX(context, [...args, '--compiler', 'program argument']);
    const offline = await runJsonX({ ...context, offline: specOfflineRun }, args);

    expect(online.programLines).toEqual(['built --compiler program argument']);
    expect(offline.programLines).toEqual(['built ']);

    for (const run of [online, offline])
    {
      expect(run.exitStatus).toBe(17);
      expect(run.document).toMatchObject({
        ok: true,
        result: {
          origin: 'built',
          route: 'native',
          target: 'aarch64-darwin',
          compilerFolderPath: compiler,
          exitStatus: 17,
        },
      });
      const notices = listSpecNoticeTexts(run.events).join('\n');

      expect(notices).toContain(SPEC_LOCAL_COMMIT);
      expect(notices).toContain('tested, not proved');
    }

    expect(proofSystem.buildRuns).toHaveLength(2);

    for (const build of proofSystem.buildRuns)
    {
      expect(build.toolchain).toMatchObject({ folderPath: compiler, integrities: null });
      expect(build.mode).toBe('release');
    }

    expect(listSpecFileRequests(published.registry)).toEqual([]);
    expect(published.registry.requests.map((request) => request.path).join('\n')).not.toContain('toolchain');
  });

  it('still needs permission to run the published source with a local compiler', async () =>
  {
    const { context, proofSystem, published } = await setUpSpecMacPackage({
      file: buildScriptFile('http', 'echo served'),
      builtText: '#!/bin/sh\necho built\n',
    });
    const compiler = await createSpecLocalCompiler();

    const run = await runJsonX(context, ['--target', 'aarch64-darwin', '--compiler', compiler, 'acme__http']);

    expect(run.document).toMatchObject({ ok: false, error: { code: 'confirmation-required' } });

    if (!run.document.ok)
    {
      expect(run.document.error.fix).toContain('--compiler');
      expect(run.document.error.fix).toContain(compiler);
    }

    expect(proofSystem.buildRuns).toEqual([]);
    expect(listSpecFileRequests(published.registry)).toEqual([]);
  });

  it('asks for a missing source alone when the compiler folder is present offline', async () =>
  {
    const { context, proofSystem } = await setUpSpecMacPackage({
      file: buildScriptFile('http', 'echo served'),
      builtText: '#!/bin/sh\necho built\n',
    });
    const compiler = await createSpecLocalCompiler();

    const run = await runJsonX(
      { ...context, offline: specOfflineRun },
      ['--target', 'aarch64-darwin', '--compiler', compiler, 'acme__http'],
    );

    expect(run.document).toMatchObject({ ok: false, error: { code: 'not-stored' } });

    if (!run.document.ok)
    {
      expect(run.document.error.message).toContain('tarball of @acme/http@1.2.0');
      expect(run.document.error.message).not.toContain('toolchain');
    }

    expect(proofSystem.buildRuns).toEqual([]);
  });

  it('checks a local Mac compiler before asking to run or downloading the sources', async () =>
  {
    const { context, proofSystem, published } = await setUpSpecMacPackage({
      file: buildScriptFile('http', 'echo served'),
      builtText: '#!/bin/sh\necho built\n',
    });
    const compiler = await createSpecLocalCompiler({ VERSION: null });

    const run = await runJsonX(context, ['--target', 'aarch64-darwin', '--compiler', compiler, 'acme__http']);

    expect(run.document).toMatchObject({ ok: false, error: { code: 'invalid-request' } });

    if (!run.document.ok)
    {
      expect(run.document.error.message).toContain('VERSION');
    }

    expect(proofSystem.buildRuns).toEqual([]);
    expect(listSpecFileRequests(published.registry)).toEqual([]);
  });

  it('refuses a compiler option when the target already has a served file', async () =>
  {
    const published = await setUpSpecPublishedPackage({
      host: SPEC_MAC_HOST,
      files: [],
      programs: [buildSpecServedProgram({ name: 'http', target: 'aarch64-darwin' })],
    });

    const run = await runJsonX(published.context, [
      '--target',
      'aarch64-darwin',
      '--compiler',
      'compiler',
      'acme__http',
    ]);

    expect(run.document).toMatchObject({ ok: false, error: { code: 'invalid-request' } });

    if (!run.document.ok)
    {
      expect(run.document.error.message).toContain('Leave out --compiler');
    }

    expect(listSpecFileRequests(published.registry)).toEqual([]);
  });

  it.each([
    { options: ['--compiler', 'folder'], message: 'Use --compiler' },
    { options: ['--compiler', 'folder', '--target', 'x86_64-linux'], message: 'Use --compiler' },
    { options: ['--compiler=', '--target', 'aarch64-darwin'], message: 'needs the path' },
  ])('refuses $options before asking the registry', async ({ options, message }) =>
  {
    const published = await setUpSpecPublishedPackage({ files: [buildScriptFile('http', 'echo served')] });
    const run = await runJsonX(published.context, [...options, '--yes', 'acme__http']);

    expect(run.document).toMatchObject({ ok: false, error: { code: 'invalid-request' } });

    if (!run.document.ok)
    {
      expect(run.document.error.message).toContain(message);
    }

    expect(published.registry.requests).toEqual([]);
  });

  it('builds for the target of a Mac from the source, and says at each run that it is tested, not proved', async () =>
  {
    const builtText = '#!/bin/sh\necho built\n';
    const builtIntegrity = computeIntegrity(Buffer.from(builtText));
    const { published, context } = await setUpSpecMacPackage({
      file: buildScriptFile('http', 'echo served'),
      builtText: builtText,
    });

    const firstRun = await runJsonX(context, ['--yes', '--target', 'aarch64-darwin', 'acme__http']);
    const secondRun = await runJsonX(context, ['--yes', '--target', 'aarch64-darwin', 'acme__http']);

    for (const run of [firstRun, secondRun])
    {
      expect(run.events).toContainEqual({
        kind: 'notice',
        text: 'http is tested, not proved: this machine built it from its source',
      });
      expect(run.programLines).toEqual(['built']);
      expect(run.document).toMatchObject({
        ok: true,
        result: {
          target: 'aarch64-darwin',
          route: 'native',
          origin: 'built',
          integrity: builtIntegrity,
          path: join(published.programsFolderPath, integrityToHexDigest(builtIntegrity), 'http'),
        },
      });
    }

    // The file for x86-64 Linux is no use here.
    expect(listSpecFileRequests(published.registry)).toEqual([]);
  });
});

const WAIT_FIX = 'Run the command again after 2026-01-03T21:00:00.000Z, in 3 days.';
const OTHER_VERSION_FIX =
  'Name another version, or none to take the newest one that fits; `bell info @acme/http` lists them.';

const httpFile = buildScriptFile('http', 'echo http');

describe('bell x of a young version', () =>
{
  it.each([
    { xArguments: ['acme__http'], call: '`bell x --allow-young @acme/http`', end: '' },
    {
      xArguments: ['--yes', 'acme__http@1.2.0'],
      call: '`bell x --allow-young --yes @acme/http@1.2.0`',
      end: ` ${OTHER_VERSION_FIX}`,
    },
    {
      xArguments: ['--target', 'x86_64-linux', '--bin', 'http', '--yes', 'acme__http'],
      call: '`bell x --allow-young --bin http --target x86_64-linux --yes @acme/http`',
      end: '',
    },
    {
      xArguments: ['acme__http', '--token', 'hunter2'],
      call: '`bell x --allow-young @acme/http`, with the same arguments',
      end: '',
    },
  ])('waits without the option, and names $call', async (testCase) =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile], versionFields: SPEC_YOUNG_FIELDS });

    const run = await runJsonX(atDefaultRegistry(published.context), testCase.xArguments);

    expect(run.document).toMatchObject({
      ok: false,
      error: {
        code: 'release-age-unmet',
        fix: `${WAIT_FIX} Or do not wait: run ${testCase.call}.${testCase.end}`,
      },
    });
    expect(JSON.stringify(run.document)).not.toContain('hunter2');
    expect(listSpecFileRequests(published.registry)).toEqual([]);
  });

  it('keeps every other option of the command in the call that takes it', async () =>
  {
    const published = await setUpSpecPublishedPackage({
      files: [httpFile],
      host: SPEC_MAC_HOST,
      versionFields: SPEC_YOUNG_FIELDS,
    });
    const otherWords = listSpecOptionWords('x');
    const { document } = await runJsonX(published.context, [...otherWords, 'acme__http']);

    expect(document).toMatchObject({ ok: false, error: { code: 'release-age-unmet' } });
    expect(document.ok ? [] : document.error.fix.split(' ')).toEqual(
      expect.arrayContaining([...otherWords, '--allow-young']),
    );
  });

  it('names a registry that is not the default one in the call that takes it', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile], versionFields: SPEC_YOUNG_FIELDS });

    expect((await runJsonX(published.context, ['acme__http'])).document).toMatchObject({
      ok: false,
      error: {
        code: 'release-age-unmet',
        fix: expect.stringContaining(
          `run \`bell x --allow-young --registry ${published.registry.url} @acme/http\`.`,
        ) as string,
      },
    });
  });

  it('runs the newest accepted one with the option, with the young package below it, and writes no file', async () =>
  {
    skipWithoutPosixShell();

    const oldFile = buildScriptFile('old', 'echo old');
    const published = await setUpSpecPublishedPackage({
      files: [httpFile, oldFile],
      programs: [httpFile.program],
      versionFields: {
        ...SPEC_YOUNG_FIELDS,
        dependencies: { acme__io: '^1.0.0' },
        platform: [buildSpecProgramCheck([{ dependencies: { acme__io: '1.1.0' }, programs: [httpFile.program] }])],
      },
      otherVersions: [
        { version: '1.1.0', platform: [buildSpecProgramCheck([{ dependencies: {}, programs: [oldFile.program] }])] },
        { version: '1.3.0', ...SPEC_YOUNG_FIELDS, platform: 'pending' },
        { version: '1.4.0', ...SPEC_YOUNG_FIELDS, platform: 'refused' },
        { version: '1.5.0', ...SPEC_YOUNG_FIELDS, yank: SPEC_YANK },
      ],
      answers: answerSpecPackage('acme__io', [{ version: '1.1.0', publishedAt: '2025-12-31T22:00:00.000Z' }]),
    });

    const waited = await runJsonX(published.context, ['--yes', 'acme__http']);
    const taken = await runJsonX(published.context, ['--yes', '--allow-young', 'acme__http']);

    expect(waited.document).toMatchObject({ ok: true, result: { version: '1.1.0', youngVersions: [] } });
    expect(waited.programLines).toEqual(['old']);
    expect(taken.document).toMatchObject({
      ok: true,
      result: {
        version: '1.2.0',
        youngVersions: [
          { name: 'acme__http', version: '1.2.0', ...SPEC_YOUNG_FIELDS },
          { name: 'acme__io', version: '1.1.0', publishedAt: '2025-12-31T22:00:00.000Z' },
        ],
      },
    });
    expect(taken.programLines).toEqual(['http']);
    expect(await readdir(published.context.cwd)).toEqual([]);
  });

  it.each([
    {
      title: 'a yanked version',
      fields: { ...SPEC_YOUNG_FIELDS, yank: SPEC_YANK },
      code: 'version-yanked',
    },
    {
      title: 'a refused version',
      fields: { ...SPEC_YOUNG_FIELDS, platform: 'refused' as const },
      code: 'version-not-accepted',
    },
    {
      title: 'a pending version',
      fields: { ...SPEC_YOUNG_FIELDS, platform: 'pending' as const },
      code: 'version-not-accepted',
    },
  ])('refuses $title with the option too', async (testCase) =>
  {
    const published = await setUpSpecPublishedPackage({ files: [httpFile], versionFields: testCase.fields });

    const run = await runJsonX(published.context, ['--yes', '--allow-young', 'acme__http@1.2.0']);

    expect(run.document).toMatchObject({ ok: false, error: { code: testCase.code } });
  });

  it('asks nothing again after a yes, and still wants the option', async () =>
  {
    skipWithoutPosixShell();

    const published = await setUpSpecPublishedPackage({ files: [httpFile], versionFields: SPEC_YOUNG_FIELDS });
    const person = buildSpecPerson('y');

    getSpecValue(
      await xCommand.run({
        options: { 'allow-young': true, 'bin': null, 'target': null, 'compiler': null, 'yes': false },
        positionals: ['acme__http'],
        programArguments: [],
      }, { ...published.context, askPerson: person.askPerson }),
    );

    const withoutOption = await runJsonX(published.context, ['acme__http']);
    const withOption = await runJsonX(published.context, ['--allow-young', 'acme__http']);

    expect(person.questions).toHaveLength(1);
    expect(withoutOption.document).toMatchObject({
      ok: false,
      error: {
        code: 'release-age-unmet',
        fix: expect.stringContaining('run `bell x --allow-young ') as string,
      },
    });
    expect(withOption).toMatchObject({ exitStatus: 0, programLines: ['http'] });
  });
});

describe('bell x of a package with a security advisory', () =>
{
  it.each(['acme__http', 'acme__http@1.2.0'])('takes the young fix of %s and names it once', async (packageText) =>
  {
    skipWithoutPosixShell();

    const published = await setUpSpecPublishedPackage(buildSpecYoungFixContent(httpFile));
    const run = await runJsonX(published.context, ['--yes', packageText]);

    expect(run.programLines).toEqual(['http']);
    expect(run.document).toMatchObject({
      ok: true,
      result: {
        version: '1.2.0',
        youngVersions: [{ name: 'acme__http', version: '1.2.0', ...SPEC_YOUNG_FIELDS }],
        youngFixes: [specYoungFix],
        waitingFixes: [],
      },
    });
    expect(listSpecNoticeTexts(run.events)).toEqual([`Skips the minimum release age: ${SPEC_YOUNG_FIX_LINE}`]);
  });

  it('names the young fix on stderr also where nobody agreed to the run', async () =>
  {
    const published = await setUpSpecPublishedPackage(buildSpecYoungFixContent(httpFile));
    const run = await runSpecBellInContext(published.context, ['x', 'acme__http']);

    expect(run.exitStatus).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain(`Skips the minimum release age: ${SPEC_YOUNG_FIX_LINE}\n`);
    expect(listSpecFileRequests(published.registry)).toEqual([]);
  });

  it('runs the affected version while its fix waits, and names the fix and until when', async () =>
  {
    skipWithoutPosixShell();

    const published = await setUpSpecPublishedPackage(buildSpecWaitingFixContent(httpFile));
    const run = await runJsonX(published.context, ['--yes', 'acme__http']);

    expect(run.document).toMatchObject({
      ok: true,
      result: { version: '1.2.0', youngVersions: [], youngFixes: [], waitingFixes: [specWaitingFix] },
    });
    expect(listSpecNoticeTexts(run.events)).toEqual([`Waits for the minimum release age: ${SPEC_WAITING_FIX_LINE}`]);
  });

  it('lets nothing skip the age where the registry sends no word on advisories', async () =>
  {
    const content = buildSpecYoungFixContent(httpFile);
    const published = await setUpSpecPublishedPackage({
      ...content,
      versionFields: { ...content.versionFields, advisories: null },
    });
    const run = await runJsonX(published.context, ['--yes', 'acme__http@1.2.0']);

    expect(run.document).toMatchObject({ ok: false, error: { code: 'release-age-unmet' } });
    expect(listSpecNoticeTexts(run.events)).toEqual([]);
  });
});

describe('bell x of a version whose program file changed', () =>
{
  it('runs no other file than the one a person agreed to, until somebody agrees again', async () =>
  {
    skipWithoutPosixShell();

    const firstFile = buildScriptFile('http', 'echo first');
    const laterFile = buildScriptFile('http', 'echo later');
    const published = await setUpSpecPublishedPackage({ files: [firstFile] });
    const person = buildSpecPerson('y');

    getSpecValue(
      await xCommand.run({
        options: { 'allow-young': false, 'bin': null, 'target': null, 'compiler': null, 'yes': false },
        positionals: ['acme__http@1.2.0'],
        programArguments: [],
      }, { ...published.context, askPerson: person.askPerson }),
    );

    const agreed = await runJsonX(published.context, ['acme__http@1.2.0']);

    // The same version, as the registry lists it once it is proved with a new version of a package below it.
    published.republish({ files: [laterFile] });

    const changed = await runJsonX(published.context, ['acme__http@1.2.0']);
    const confirmed = await runJsonX(published.context, ['--yes', 'acme__http@1.2.0']);

    expect(person.questions).toHaveLength(1);
    expect(agreed).toMatchObject({ exitStatus: 0, programLines: ['first'] });
    expect(changed.exitStatus).toBe(1);
    expect(changed.programLines).toEqual([]);
    expect(changed.document).toMatchObject({ ok: false, error: { code: 'confirmation-required' } });
    expect(confirmed).toMatchObject({ exitStatus: 0, programLines: ['later'] });
    expect(confirmed.document).toMatchObject({ result: { version: '1.2.0', integrity: laterFile.integrity } });
  });
});

// Each run ends with 5.
const DOCKER_WITH_IMAGE_SCRIPT = '[ "$1" = run ] && exit 5; exit 0';
const DOCKER_WITHOUT_IMAGE_SCRIPT = '[ "$1" = run ] && exit 5; exit 1';

describe('bell x on a machine that needs Docker', () =>
{
  it.each([
    { title: 'a Mac with Apple silicon', host: SPEC_CONTAINER_HOST, containerFilePath: null },
    { title: 'a Mac with an Intel processor', host: SPEC_INTEL_MAC_HOST, containerFilePath: null },
    { title: 'Linux on arm64', host: { ...SPEC_SUPPORTED_HOST, arch: 'arm64' }, containerFilePath: null },
    { title: 'Windows on x86-64', host: SPEC_WINDOWS_HOST, containerFilePath: '/rattlebell/program/http' },
  ])('runs the proved file in Docker on $title, and refuses it once it changed', async ({ host, containerFilePath }) =>
  {
    const published = await setUpSpecDockerPackage({
      files: [httpFile],
      host: host,
      dockerScript: DOCKER_WITH_IMAGE_SCRIPT,
    });
    const filePath = join(published.programsFolderPath, integrityToHexDigest(httpFile.integrity), 'http');

    const run = await runJsonX(published.context, ['--yes', 'acme__http', 'notes.txt']);

    expect(run.exitStatus).toBe(5);
    expect(run.document).toMatchObject({
      ok: true,
      result: { target: 'x86_64-linux', route: 'container', origin: 'proved', path: filePath, exitStatus: 5 },
    });
    expect(await readFile(published.callsPath, 'utf8')).toContain(
      ` ${containerFilePath ?? filePath} notes.txt\n`,
    );
    expect(run.events.filter((event) => event.kind === 'notice')).toEqual([]);

    await chmod(filePath, 0o755);
    await writeFile(filePath, '#!/bin/sh\necho changed\n');

    const changedRun = await runJsonX(published.context, ['--yes', 'acme__http']);

    expect(changedRun.document).toMatchObject({ ok: false, error: { code: 'integrity-mismatch' } });
    expect((await readFile(published.callsPath, 'utf8')).match(/^run --rm /gmu)).toHaveLength(1);
  });

  it('names the image that a first run downloads', async () =>
  {
    const published = await setUpSpecDockerPackage({
      files: [httpFile],
      host: SPEC_CONTAINER_HOST,
      dockerScript: DOCKER_WITHOUT_IMAGE_SCRIPT,
    });

    const run = await runJsonX(published.context, ['--yes', 'acme__http']);

    expect(run.exitStatus).toBe(5);
    expect(listSpecNoticeTexts(run.events)).toEqual([expect.stringContaining(compilerImage.reference)]);
  });

  it('builds nothing by itself on a Mac without a file, and names the call that builds', async () =>
  {
    const published = await setUpSpecDockerPackage({
      files: [httpFile],
      host: SPEC_MAC_HOST,
      dockerScript: DOCKER_WITH_IMAGE_SCRIPT,
      programs: [buildSpecWithheldProgram({ name: 'http', cause: { kind: 'file-missing' } })],
    });

    const run = await runJsonX(atDefaultRegistry(published.context), ['--yes', '--bin', 'http', 'acme__http']);

    expect(run.document).toMatchObject({
      ok: false,
      error: {
        code: 'program-not-found',
        message: expect.stringContaining('The registry holds no file of the program http') as string,
        fix: expect.stringContaining(
          '`bell x --bin http --target aarch64-darwin --yes @acme/http` builds http from its source on this machine',
        ) as string,
      },
    });
    // Nothing asked Docker either.
    expect(await isPathPresent(published.callsPath)).toBe(false);
  });

  it('names the same call without --target where a Mac lacks what a build needs', async () =>
  {
    const published = await setUpSpecDockerPackage({
      files: [httpFile],
      host: SPEC_MAC_HOST,
      dockerScript: DOCKER_WITH_IMAGE_SCRIPT,
    });

    const run = await runJsonX(
      atDefaultRegistry(published.context),
      ['--yes', '--target', 'aarch64-darwin', 'acme__http'],
    );

    expect(run.document).toMatchObject({
      ok: false,
      error: {
        code: 'toolchain-not-found',
        fix: expect.stringContaining('`bell x --yes @acme/http` runs the proved file of http in Docker.') as string,
      },
    });
  });
});
