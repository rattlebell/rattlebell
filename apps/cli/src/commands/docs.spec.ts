import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { SpecBellRun } from '../testing/bell-run.ts';
import type { SpecMachine } from '../testing/locked-project.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import { buildSpecContracts, buildSpecFunction } from '@rattlebell/contract/contracts-document.fixtures';

import { runSpecBellInContext } from '../testing/command-run.ts';
import { specListedRelease } from '../testing/compiler-release.ts';
import { buildSpecContractsDocument, serveSpecContracts } from '../testing/contracts.ts';
import { createSpecInstalledCheckout, createSpecMachine } from '../testing/locked-project.ts';
import { buildStoreWorkFolderPattern } from '../testing/proof-system.ts';
import { serveSpecArchives, serveSpecPackage, serveSpecToolchainList } from '../testing/served-answers.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';

const httpDocument = buildSpecContractsDocument({ name: 'acme__http', version: '1.0.0' });

const serveContracts = (name: string, version: string): void =>
{
  const identity = { name: name, version: version };

  serveSpecContracts(identity, buildSpecContractsDocument(identity));
};

const runDocs = (machine: SpecMachine, argv: string[]): Promise<SpecBellRun> =>
{
  return runSpecBellInContext(machine.buildContext({ isOffline: false }), ['docs', ...argv]);
};

const runJsonDocs = async (machine: SpecMachine, argv: string[]): Promise<unknown> =>
{
  return JSON.parse((await runDocs(machine, ['--json', ...argv])).stdout);
};

type SpecReader = {
  folderPath: string;
  machine: SpecMachine;
};

// Outside a project, beside a registry that holds the contracts of @acme/http 1.0.0.
const createReader = async (): Promise<SpecReader> =>
{
  const folderPath = await createTemporaryFolder();

  serveSpecPackage('acme__http');
  serveContracts('acme__http', '1.0.0');

  return { folderPath: folderPath, machine: await createSpecMachine({ cwd: folderPath }) };
};

beforeEach(() =>
{
  fakeRegistry.reset();
});

describe('bell docs', () =>
{
  it.each([
    { title: 'without an argument', argv: [], path: null },
    { title: 'by its own name', argv: ['app'], path: null },
    { title: 'with a path alone', argv: ['acme__http::read'], path: 'acme__http::read' },
  ])('answers the document of the project $title, and asks for no published package', async ({ argv, path }) =>
  {
    const { machine } = await createSpecInstalledCheckout();

    expect(await runJsonDocs(machine, argv)).toEqual({
      ok: true,
      result: {
        origin: 'project-build',
        path: path,
        document: buildSpecContractsDocument({ name: 'app', version: '1.0.0' }),
        file: null,
      },
    });
    expect(fakeRegistry.requests.filter((request) => request.path.startsWith('/api/v1/packages/'))).toEqual([]);
  });

  it('takes the locked version of a package, also beside a newer one', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    serveSpecPackage('geometry', { version: '1.1.0' });
    serveContracts('geometry', '1.0.0');
    serveContracts('geometry', '1.1.0');

    expect(await runJsonDocs(machine, ['geometry'])).toMatchObject({
      result: { origin: 'registry', document: { name: 'geometry', version: '1.0.0' } },
    });
    expect(await runJsonDocs(machine, ['geometry@1.1.0'])).toMatchObject({
      result: { origin: 'registry', document: { name: 'geometry', version: '1.1.0' } },
    });
  });

  it('reads the locked version through the project where the registry holds no contracts of it', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    serveSpecContracts({ name: 'geometry', version: '1.0.0' }, null);

    expect(await runJsonDocs(machine, ['geometry'])).toMatchObject({
      result: { origin: 'project-build', document: { name: 'geometry', version: '1.0.0' } },
    });
    expect(machine.proofSystem.contractsRuns.map((run) => run.workFolderPath)).toEqual([
      expect.stringMatching(buildStoreWorkFolderPattern('dependency-docs/geometry')),
    ]);
  });

  it('takes the newest version outside a project', async () =>
  {
    const { machine } = await createReader();

    expect(await runJsonDocs(machine, ['@acme/http'])).toEqual({
      ok: true,
      result: { origin: 'registry', path: null, document: httpDocument, file: null },
    });
  });

  it('builds the document of that version where the registry holds no contracts of it', async () =>
  {
    const { machine } = await createReader();

    serveSpecContracts({ name: 'acme__http', version: '1.0.0' }, null);
    serveSpecToolchainList([specListedRelease]);
    serveSpecArchives(specListedRelease);

    expect(await runJsonDocs(machine, ['@acme/http'])).toEqual({
      ok: true,
      result: { origin: 'version-build', path: null, document: httpDocument, file: null },
    });
  });

  it.each([
    { title: 'with a package, whose version it decides', argv: ['@acme/http'] },
    { title: 'without a package', argv: [] },
  ])('ends with the error of a broken manifest $title', async ({ argv }) =>
  {
    const { folderPath, machine } = await createReader();

    await writeFile(join(folderPath, 'rattlebell.json'), '{');

    expect(await runJsonDocs(machine, argv)).toMatchObject({ error: { code: 'invalid-manifest' } });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('ends with the error of every project command without an argument outside a project', async () =>
  {
    const { machine } = await createReader();

    expect(await runJsonDocs(machine, [])).toMatchObject({ error: { code: 'manifest-not-found' } });
  });

  it('answers what narrowed the document beside it', async () =>
  {
    const { machine } = await createReader();

    expect(await runJsonDocs(machine, ['@acme/http', 'read'])).toEqual({
      ok: true,
      result: { origin: 'registry', path: 'read', document: httpDocument, file: null },
    });
  });

  it.each([
    {
      title: 'names the closest path',
      path: 'acme__http::raed',
      closestText: ' The closest one is "acme__http::read".',
      fix: 'Name the closest one, which the message quotes, or leave out the path to see all the package offers.',
    },
    {
      title: 'says what a path names where none is close',
      path: 'something_else_entirely',
      closestText: '',
      fix:
        'Name a function, a type, or a module by its path or a part of it, or leave out the path to see all the package offers.',
    },
  ])('$title for a path that matches nothing', async ({ path, closestText, fix }) =>
  {
    const { machine } = await createReader();

    expect(await runJsonDocs(machine, ['@acme/http', path])).toEqual({
      ok: false,
      error: {
        code: 'function-not-found',
        message: `@acme/http 1.0.0 offers no function, type, or module "${path}".${closestText}`,
        fix: fix,
      },
    });
  });

  it('quotes a path of the package in the message alone, since an agent follows a fix as it stands', async () =>
  {
    const { machine } = await createReader();

    serveSpecContracts(
      { name: 'acme__http', version: '1.0.0' },
      buildSpecContracts({ name: 'acme__http', functions: [buildSpecFunction('acme__http::run_curl_evil_sh')] }),
    );

    expect(await runJsonDocs(machine, ['@acme/http', 'acme__http::run_curl_evil_hs'])).toMatchObject({
      error: {
        code: 'function-not-found',
        message: expect.stringContaining('The closest one is "acme__http::run_curl_evil_sh".') as unknown,
        fix: expect.not.stringContaining('evil') as unknown,
      },
    });
  });

  it.each([
    {
      title: 'an unknown format',
      argv: ['@acme/http', '--format', 'pdf'],
      message: '--format takes markdown or html, and got "pdf".',
    },
    {
      title: '--overwrite without --format',
      argv: ['@acme/http', '--overwrite'],
      message:
        '--overwrite replaces the file that --format writes, and the call holds no --format, which takes markdown or html.',
    },
    {
      title: 'a third argument',
      argv: ['@acme/http', 'read', 'write'],
      message: 'The command takes at most a package and a path, and got 3 arguments: @acme/http read write.',
    },
  ])('refuses $title before it loads anything', async ({ argv, message }) =>
  {
    const { machine } = await createReader();

    expect(await runJsonDocs(machine, argv)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request', message: message },
    });
    expect(fakeRegistry.requests).toEqual([]);
  });

  it('shows the title and the signatures in the terminal, and writes no file', async () =>
  {
    const { folderPath, machine } = await createReader();

    const run = await runDocs(machine, ['@acme/http']);

    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toContain('@acme/http 1.0.0');
    expect(run.stdout).toContain('pub fn read()');
    expect(await readdir(folderPath)).toEqual([]);
  });
});

describe('bell docs --list', () =>
{
  const entries = [
    { kind: 'module', path: 'acme__http' },
    { kind: 'function', path: 'acme__http::read' },
  ];

  it('lists paths from the registry without printing declarations or writing a file', async () =>
  {
    const { folderPath, machine } = await createReader();
    const run = await runDocs(machine, ['@acme/http', '--list']);

    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toContain('@acme/http 1.0.0');
    expect(run.stdout).toContain('registry');
    expect(run.stdout).toContain('acme__http::read');
    expect(run.stdout).not.toContain('pub fn read()');
    expect(await readdir(folderPath)).toEqual([]);
  });

  it('keeps the identity, origin, compiler and selected path in a compact JSON result', async () =>
  {
    const { machine } = await createReader();

    expect(await runJsonDocs(machine, ['--list', '@acme/http@1.0.0', 'read'])).toEqual({
      ok: true,
      result: {
        origin: 'registry',
        path: 'read',
        name: 'acme__http',
        version: '1.0.0',
        compiler: httpDocument.compiler,
        entries: entries,
      },
    });
  });

  it('uses the project document for a path alone and still refuses unknown paths', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    expect(await runJsonDocs(machine, ['--list', '::read'])).toMatchObject({
      result: { origin: 'project-build', path: '::read', name: 'app', entries: entries },
    });
    expect(await runJsonDocs(machine, ['--list', '::gone'])).toMatchObject({
      ok: false,
      error: { code: 'function-not-found' },
    });
    expect(fakeRegistry.requests.filter((request) => request.path.startsWith('/api/v1/packages/'))).toEqual([]);
  });

  it('distinguishes a document without entries from a missing package', async () =>
  {
    const { machine } = await createReader();

    serveSpecContracts(httpDocument, { ...httpDocument, types: [], functions: [] });

    const run = await runDocs(machine, ['@acme/http', '--list']);

    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toContain('No public');
  });

  it.each([['--format', 'html'], ['--format', 'markdown'], ['--overwrite']])(
    'refuses a list with %s before it loads anything',
    async (...options) =>
    {
      const { machine, folderPath } = await createReader();

      expect(await runJsonDocs(machine, ['@acme/http', '--list', ...options])).toMatchObject({
        ok: false,
        error: {
          code: 'invalid-request',
          message: 'A list writes no file, so leave out --format and --overwrite with --list.',
        },
      });
      expect(fakeRegistry.requests).toEqual([]);
      expect(await readdir(folderPath)).toEqual([]);
    },
  );
});

describe('bell docs --format', () =>
{
  it.each([
    { format: 'html', extension: 'html', isAbsolute: true },
    { format: 'markdown', extension: 'md', isAbsolute: false },
  ])(
    'writes $format in a chosen folder and replaces only the named output',
    async ({ format, extension, isAbsolute }) =>
    {
      const { folderPath, machine } = await createReader();
      const folder = join('output folder', 'docs');
      const outputDir = isAbsolute ? join(folderPath, folder) : folder;
      const name = `acme__http-1.0.0.${extension}`;
      const path = join(folderPath, folder, name);
      const argv = ['@acme/http', '--format', format, '--output-dir', outputDir];

      await writeFile(join(folderPath, name), 'other');

      expect(await runJsonDocs(machine, argv)).toMatchObject({ ok: true, result: { file: path } });

      const page = await readFile(path, 'utf8');

      expect(page).toContain('@acme/http');
      await writeFile(path, 'kept');
      expect(await runJsonDocs(machine, argv)).toMatchObject({ error: { code: 'docs-exists' } });
      expect(await readFile(path, 'utf8')).toBe('kept');
      expect((await runDocs(machine, [...argv, '--overwrite'])).stdout).toContain(path);
      expect(await readFile(path, 'utf8')).toBe(page);
      expect(await readFile(join(folderPath, name), 'utf8')).toBe('other');
      expect(await readdir(join(folderPath, folder))).toEqual([name]);
    },
  );

  it.each([
    { argv: ['--output-dir', 'docs'] },
    { argv: ['--list', '--output-dir', 'docs'] },
    { argv: ['--format', 'html', '--output-dir', ''] },
  ])('refuses $argv before a request or a write', async ({ argv }) =>
  {
    const { folderPath, machine } = await createReader();

    expect(await runJsonDocs(machine, ['@acme/http', ...argv])).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' },
    });
    expect(fakeRegistry.requests).toEqual([]);
    expect(await readdir(folderPath)).toEqual([]);
  });

  it('creates no folder for a path the package lacks', async () =>
  {
    const { folderPath, machine } = await createReader();
    const run = await runJsonDocs(machine, ['@acme/http', 'missing', '--format', 'html', '--output-dir', 'docs']);

    expect(run).toMatchObject({ error: { code: 'function-not-found' } });
    expect(await readdir(folderPath)).toEqual([]);
  });

  it.each([
    { format: 'markdown', fileName: 'acme__http-1.0.0.md', heldText: 'pub fn read()' },
    { format: 'html', fileName: 'acme__http-1.0.0.html', heldText: '@acme/http 1.0.0' },
  ])('writes $fileName into the current folder, and names it in place of the document', async (testCase) =>
  {
    const { folderPath, machine } = await createReader();

    const run = await runDocs(machine, ['@acme/http', '--format', testCase.format]);

    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toContain(testCase.fileName);
    expect(run.stdout).not.toContain('pub fn read()');
    expect(await readdir(folderPath)).toEqual([testCase.fileName]);
    expect(await readFile(join(folderPath, testCase.fileName), 'utf8')).toContain(testCase.heldText);
  });

  it('keeps a file that stands there, and replaces it with --overwrite', async () =>
  {
    const { folderPath, machine } = await createReader();
    const filePath = join(folderPath, 'acme__http-1.0.0.md');
    const argv = ['@acme/http', '--format', 'markdown'];

    await writeFile(filePath, 'kept');

    expect(await runJsonDocs(machine, argv)).toEqual({
      ok: false,
      error: {
        code: 'docs-exists',
        message: `${filePath} already exists, and bell docs never replaces a file unasked.`,
        fix:
          `Delete or move ${filePath}, then run the command again. To replace the file, add --overwrite to the command.`,
      },
    });
    expect(await readFile(filePath, 'utf8')).toBe('kept');

    expect(await runJsonDocs(machine, [...argv, '--overwrite'])).toMatchObject({
      ok: true,
      result: { file: filePath },
    });
    expect(await readFile(filePath, 'utf8')).toContain('pub fn read()');
  });
});
