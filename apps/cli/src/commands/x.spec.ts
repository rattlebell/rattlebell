import { chmod, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CommandJsonDocument } from '@rattlebell/contract/command-json';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { DEFAULT_REGISTRY_URL } from '@rattlebell/contract/commands';
import { buildCompilerArchivePath, buildTarballPath } from '@rattlebell/contract/registry-layout';
import { integrityToHexDigest } from '@rattlebell/contract/versions';

import type { CommandContext, CommandEvent } from '../command.ts';
import type { SpecBellRun } from '../testing/bell-run.ts';
import type { SpecProgramFile } from '../testing/published-programs.ts';

import { createCompilerStore } from '../lib/compiler-store.ts';
import { createPackageStore } from '../lib/store.ts';
import { runSpecBell } from '../testing/bell-run.ts';
import { SPEC_MAC_HOST } from '../testing/command-context.ts';
import { specListedMacBuild, specLockedMacBuild, specMacBuildBytes } from '../testing/compiler-release.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { buildSpecPrograms, createSpecProofSystem } from '../testing/proof-system.ts';
import {
  answerBytes,
  buildSpecProgramFile,
  listSpecFileRequests,
  setUpSpecPublishedPackage,
} from '../testing/published-programs.ts';
import { buildSpecTarball } from '../testing/tarballs.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { commands } from './index.ts';

const buildScriptFile = (name: string, script: string): SpecProgramFile =>
{
  return buildSpecProgramFile(name, `#!/bin/sh\n${script}\n`);
};

// The texts of a run that names no registry; the requests still go to the one of the spec.
const atDefaultRegistry = (context: CommandContext): CommandContext =>
{
  return { ...context, registryUrl: DEFAULT_REGISTRY_URL };
};

// A run of the real commands in the context of the package.
const runInContext = (context: CommandContext, argv: string[]): Promise<SpecBellRun> =>
{
  return runSpecBell({
    argv: argv,
    commandEntries: commands,
    buildContext: (params) =>
    {
      return Promise.resolve({
        success: true,
        value: {
          ...context,
          report: params.report,
          askPerson: params.askPerson,
          programTerminal: params.programTerminal,
        },
      });
    },
  });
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
  const run = await runInContext(context, ['--json', 'x', ...xArguments]);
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
        program: 'serve',
        target: 'x86_64-linux',
        origin: 'proved',
        integrity: file.integrity,
        path: join(published.programsFolderPath, integrityToHexDigest(file.integrity), 'serve'),
        exitStatus: 3,
      },
    });
  });

  it('hands the program every argument behind the package unread', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: [buildScriptFile('http', 'printf "%s\\n" "$@"')] });
    const programArguments = ['--help', '--', '--yes', '--json', 'a b', '', '--bin=other', '--'];

    const run = await runJsonX(published.context, ['--yes', 'acme__http@1.2.0', ...programArguments]);

    expect(run.exitStatus).toBe(0);
    expect(run.programLines).toEqual(programArguments);
  });

  it('runs the program --bin names, and without it the one named like the package', async () =>
  {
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
        fix: 'Name the one to run, such as `bell x --bin migrate @acme/http`.',
      },
    },
    {
      title: 'the same programs of a version the call names, which the fix keeps',
      xArguments: ['--yes', 'acme__http@1.2.0'],
      error: {
        code: 'invalid-request',
        message: '@acme/http 1.2.0 has several programs, and none is named like it: migrate, serve.',
        fix: 'Name the one to run, such as `bell x --bin migrate @acme/http@1.2.0`.',
      },
    },
    {
      title: 'a call without a package',
      xArguments: ['--yes'],
      error: {
        code: 'invalid-request',
        message:
          'The command takes exactly one package as <name>[@<version>], and got none; the usage is `bell x [--bin <program>] [--target <target>] [--yes] <name>[@<version>] [<argument>...]`.',
        fix:
          'Run `bell x [--bin <program>] [--target <target>] [--yes] <name>[@<version>] [<argument>...]` with one package, written as @acme/http or, for one exact version, as @acme/http@1.2.0.',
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
          `Name the one to run, such as \`bell x --bin migrate --registry ${published.registry.url} @acme/http\`.`,
      },
    });
    expect(unconfirmed.document).toMatchObject({
      ok: false,
      error: {
        code: 'confirmation-required',
        fix: expect.stringContaining(
          `as in \`bell x --yes --bin serve --registry ${published.registry.url} @acme/http@1.2.0\`.`,
        ) as string,
      },
    });
  });

  it.each([
    { xArguments: ['acme__http'], confirmedCall: 'bell x --yes @acme/http' },
    { xArguments: ['acme__http@1.2.0', 'notes.txt'], confirmedCall: 'bell x --yes @acme/http@1.2.0' },
    { xArguments: ['--bin', 'migrate', 'acme__http'], confirmedCall: 'bell x --yes --bin migrate @acme/http' },
    {
      xArguments: ['--bin', 'migrate', 'acme__http@1.2.0'],
      confirmedCall: 'bell x --yes --bin migrate @acme/http@1.2.0',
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
    const published = await setUpSpecPublishedPackage({
      files: [buildScriptFile('http', 'env > seen')],
      env: { PATH: '/usr/bin:/bin', PORT: '8000', RATTLEBELL_TOKEN: 'bell_ci_spec' },
    });

    const run = await runInContext(published.context, ['x', '--yes', 'acme__http']);
    const seenText = await readFile(join(published.context.cwd, 'seen'), 'utf8');

    expect(run).toMatchObject({ exitStatus: 0, stdout: '' });
    expect(run.stderr).toMatch(/^Resolving @acme\/http\nDownloading http of @acme\/http 1\.2\.0, \d+ bytes\n$/u);
    expect(seenText).toContain('PORT=8000');
    expect(seenText).not.toContain('RATTLEBELL_');
    expect(await readdir(published.context.cwd)).toEqual(['seen']);
  });

  it('builds the program from its source on a Mac, and says at each run that it is tested, not proved', async () =>
  {
    const builtText = '#!/bin/sh\necho built\n';
    const builtIntegrity = computeIntegrity(Buffer.from(builtText));
    const tarball = buildSpecTarball({
      manifest: buildSpecCrateManifest({ name: 'acme__http', version: '1.2.0', root: 'src/main.rt' }),
      files: { 'src/main.rt': 'fn main() {}\n' },
    });
    const toolchainPath = buildCompilerArchivePath({
      compiler: specLockedMacBuild.compiler,
      kind: 'build',
      integrity: specLockedMacBuild.buildIntegrity,
    });
    const published = await setUpSpecPublishedPackage({
      files: [buildScriptFile('http', 'echo served')],
      host: SPEC_MAC_HOST,
      toolchains: [specListedMacBuild],
      tarballIntegrity: tarball.version.integrity,
      answers: {
        [buildTarballPath(tarball.version.name, tarball.version.version)]: answerBytes(tarball.bytes),
        [toolchainPath]: answerBytes(specMacBuildBytes),
      },
    });
    const proofSystem = createSpecProofSystem({ buildProject: (run) => buildSpecPrograms(run, { http: builtText }) });
    const context = {
      ...published.context,
      store: createPackageStore(await createTemporaryFolder()),
      compilers: createCompilerStore(await createTemporaryFolder()),
      buildProofSystem: proofSystem.buildProofSystem,
    };

    const firstRun = await runJsonX(context, ['--yes', 'acme__http']);
    const secondRun = await runJsonX(context, ['--yes', 'acme__http']);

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
