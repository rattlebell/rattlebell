import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { SpecBellRun } from '../testing/bell-run.ts';
import type { SpecMachine } from '../testing/locked-project.ts';

import { fakeRegistry } from '@rattlebell/contract/client.fixtures';
import {
  buildSpecClause,
  buildSpecContracts,
  buildSpecFunction,
} from '@rattlebell/contract/contracts-document.fixtures';
import { coverageCommandJsonDocumentSchema } from '@rattlebell/contract/coverage-command';
import { parseJsonText } from '@rattlebell/contract/json-text';
import { escapeWorkflowProperty } from '@rattlebell/contract/workflow-annotation';

import { buildSpecSourcesRejected } from '@rattlebell/proof-system/rejected-sources.fixtures';

import { runSpecBell } from '../testing/bell-run.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import { specListedRelease } from '../testing/compiler-release.ts';
import { buildSpecContractsDocument, serveSpecContracts } from '../testing/contracts.ts';
import { createSpecInstalledCheckout, createSpecMachine } from '../testing/locked-project.ts';
import { buildStoreWorkFolderPattern, createSpecProofSystem } from '../testing/proof-system.ts';
import { serveSpecArchives, serveSpecPackage, serveSpecToolchainList } from '../testing/served-answers.ts';
import { createTemporaryFolder } from '../testing/temporary-folder.ts';
import { commands } from './index.ts';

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
      message: '--overwrite needs --format or --sarif with --contract-coverage.',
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

describe('bell docs --contract-coverage', () =>
{
  const args = ['@acme/http', '--contract-coverage'];
  const inherited = buildSpecClause('ensures', 'result > 0', { place: null });
  const marked = buildSpecFunction('acme__http::marked', { isTotal: true, isPanicFree: true });
  const covered = buildSpecFunction('acme__http::covered', { clauses: [inherited] });
  const incomplete = buildSpecFunction('acme__http::partial', { isComplete: false, clauses: [inherited] });
  const unknown = buildSpecFunction('acme__http::unknown', { isComplete: false });

  it('keeps marks, unreadable clauses and complete inherited contracts apart', async () =>
  {
    const { machine, folderPath } = await createReader();

    serveSpecContracts(httpDocument, { ...httpDocument, functions: [incomplete, covered, marked, unknown] });

    const run = await runDocs(machine, [...args, '--json', '--fail-on-missing']);

    expect(run.exitStatus).toBe(2);
    expect(JSON.parse(run.stdout)).toEqual({
      ok: true,
      result: {
        origin: 'registry',
        path: null,
        name: httpDocument.name,
        version: httpDocument.version,
        compiler: httpDocument.compiler,
        failOnMissing: true,
        coverage: { total: 4, withClauses: 1, withoutClauses: 1, incomplete: 2 },
        gaps: [
          {
            path: incomplete.path,
            compilerPath: incomplete.compilerPath,
            place: incomplete.place,
            reason: 'incomplete',
          },
          { path: marked.path, compilerPath: marked.compilerPath, place: marked.place, reason: 'no-clauses' },
          { path: unknown.path, compilerPath: unknown.compilerPath, place: unknown.place, reason: 'incomplete' },
        ],
      },
    });
    expect(await readdir(folderPath)).toEqual([]);
  });

  it('names the gaps and their declarations without printing every signature', async () =>
  {
    const { machine } = await createReader();

    serveSpecContracts(httpDocument, { ...httpDocument, functions: [marked, covered, unknown] });

    const run = await runDocs(machine, [...args, '--plain']);

    expect(run.exitStatus).toBe(0);
    expect(run.stdout).toContain('@acme/http 1.0.0');
    expect(run.stdout).toContain('registry');
    expect(run.stdout).toContain('3 public functions');
    expect(run.stdout).toContain('No clauses');
    expect(run.stdout).toContain(marked.path);
    expect(run.stdout).toContain('Incomplete');
    expect(run.stdout).toContain(unknown.path);
    expect(run.stdout).toContain('src/lib.rt:1:1');
    expect(run.stdout).not.toContain(covered.path);
    expect(run.stdout).not.toContain('pub fn');
  });

  it.each([
    { name: 'complete inherited contract', functions: [covered], status: 0 },
    { name: 'empty selection', functions: [], status: 3 },
    { name: 'unreadable inheritance', functions: [unknown], status: 3 },
    { name: 'partly read contract', functions: [covered, incomplete], status: 3 },
  ])('uses the strict status $status for $name', async ({ functions, status }) =>
  {
    const { machine } = await createReader();

    serveSpecContracts(httpDocument, { ...httpDocument, functions: functions });

    const run = await runDocs(machine, [...args, '--fail-on-missing', '--plain']);

    expect(run.exitStatus).toBe(status);
    if (functions.length === 0)
    {
      expect(run.stdout).toContain('No public functions');
    }
  });

  it('counts only the public functions named by the selected path', async () =>
  {
    const { machine } = await createReader();

    serveSpecContracts(httpDocument, { ...httpDocument, functions: [marked, covered, unknown] });
    expect(await runJsonDocs(machine, [...args, 'covered'])).toEqual({
      ok: true,
      result: {
        origin: 'registry',
        path: 'covered',
        name: httpDocument.name,
        version: httpDocument.version,
        compiler: httpDocument.compiler,
        coverage: { total: 1, withClauses: 1, withoutClauses: 0, incomplete: 0 },
        gaps: [],
      },
    });
  });

  it('reads the installed project and preserves an unknown path error', async () =>
  {
    const { machine } = await createSpecInstalledCheckout();

    expect(await runJsonDocs(machine, ['--contract-coverage', '::read'])).toMatchObject({
      result: {
        origin: 'project-build',
        path: '::read',
        name: 'app',
        coverage: { total: 1, withClauses: 0, withoutClauses: 1, incomplete: 0 },
        gaps: [{ path: 'acme__http::read', reason: 'no-clauses' }],
      },
    });
    expect(await runJsonDocs(machine, ['--contract-coverage', '::absent'])).toMatchObject({
      ok: false,
      error: { code: 'function-not-found' },
    });
    expect(fakeRegistry.requests.filter((request) => request.path.startsWith('/api/v1/packages/'))).toEqual([]);
  });

  const runOnActions = (machine: SpecMachine, options: string[], cwd?: string): Promise<SpecBellRun> =>
  {
    const context = machine.buildContext({ isOffline: false });

    return runSpecBell({
      argv: ['docs', '--contract-coverage', ...options],
      env: { GITHUB_ACTIONS: 'true' },
      commandEntries: commands,
      buildContext: ({ report }) =>
        Promise.resolve({ success: true, value: { ...context, cwd: cwd ?? context.cwd, report: report } }),
    });
  };

  it.each([
    { options: [], level: 'warning', status: 0 },
    { options: ['--fail-on-missing'], level: 'error', status: 2 },
  ])('links a gap to its declaration in the project at level $level', async ({ options, level, status }) =>
  {
    const { machine, folderPath } = await createSpecInstalledCheckout();
    const cwd = join(folderPath, 'src');
    const relative = 'reports/public contracts.sarif';
    const file = join(cwd, relative);
    const text = await runOnActions(machine, ['app', '--plain', ...options, '--sarif', relative], cwd);
    const source = escapeWorkflowProperty(join(cwd, 'lib.rt'));

    expect(text.exitStatus).toBe(status);
    expect(text.stderr).toContain(`::${level} file=${source},line=1,col=1,title=`);
    expect(text.stderr).toContain('acme__http::read has no contract clauses.');
    expect(text.stdout).toContain(file);

    const data = await readFile(file, 'utf8');

    expect(data).not.toContain(folderPath);
    expect(parseJsonText(data)).toMatchObject({
      version: '2.1.0',
      runs: [{
        tool: {
          driver: {
            name: 'bell docs',
            informationUri: 'https://rattlebell.com/docs/documenting',
            rules: [{ id: 'missing-contract' }],
          },
        },
        properties: { total: 1, withoutClauses: 1, withClauses: 0, incomplete: 0, exitStatus: status },
        results: [{
          ruleId: 'missing-contract',
          level: level,
          message: { text: 'acme__http::read has no contract clauses.' },
          locations: [{
            physicalLocation: {
              artifactLocation: { uri: 'src/lib.rt', uriBaseId: 'SRCROOT' },
              region: { startLine: 1, startColumn: 1 },
            },
          }],
        }],
      }],
    });

    const json = await runOnActions(machine, ['--json', ...options, '--sarif', relative, '--overwrite'], cwd);

    expect(json.exitStatus).toBe(status);
    expect(json.stderr).not.toContain(`::${level}`);
    expect(coverageCommandJsonDocumentSchema.parse(parseJsonText(json.stdout))).toMatchObject({
      ok: true,
      result: { sarifFile: file, projectFolder: folderPath, gaps: [{ reason: 'no-clauses' }] },
    });
    expect(await readFile(file, 'utf8')).toBe(data);
  });

  it('keeps the previous report without --overwrite, even when every function has clauses', async () =>
  {
    const { machine, folderPath } = await createReader();
    const path = join(folderPath, 'report.sarif');
    const options = [...args, '--sarif', path, '--fail-on-missing'];

    serveSpecContracts(httpDocument, { ...httpDocument, functions: [covered] });
    await writeFile(path, 'previous');
    expect(await runJsonDocs(machine, options)).toMatchObject({ ok: false, error: { code: 'docs-report-exists' } });
    expect(await readFile(path, 'utf8')).toBe('previous');
    expect((await runDocs(machine, [...options, '--overwrite'])).exitStatus).toBe(0);
    expect(parseJsonText(await readFile(path, 'utf8'))).toMatchObject({
      runs: [{ results: [], properties: { exitStatus: 0, withClauses: 1 } }],
    });
  });

  it('reports the declaration the compiler could not read in the project', async () =>
  {
    const error = {
      crateName: 'app',
      message: 'expected an argument',
      place: { path: 'src/lib.rt', line: 6, column: 2 },
    };
    const proofSystem = createSpecProofSystem({
      loadContracts: () => Promise.resolve(buildSpecSourcesRejected(error)),
    });
    const { machine, folderPath } = await createSpecInstalledCheckout(proofSystem);
    const result = await runJsonDocs(machine, ['--contract-coverage']);

    expect(coverageCommandJsonDocumentSchema.parse(result)).toMatchObject({
      ok: false,
      error: {
        code: 'build-failed',
        rejectedSources: { projectName: 'app', projectFolder: folderPath, errors: [error] },
      },
    });
  });

  it('leaves locations out for a dependency built in the same project', async () =>
  {
    const { machine, folderPath } = await createSpecInstalledCheckout();
    const path = join(folderPath, 'reports', 'dependency.sarif');

    serveSpecContracts({ name: 'geometry', version: '1.0.0' }, null);

    const text = await runOnActions(machine, ['geometry', '--plain', '--sarif', path]);

    expect(text.exitStatus).toBe(0);
    expect(text.stderr).toContain('::warning title=');
    expect(text.stderr).toContain('geometry');
    expect(text.stderr).not.toContain('file=');
    expect(parseJsonText(await readFile(path, 'utf8'))).toMatchObject({
      runs: [{ results: [{ ruleId: 'missing-contract', locations: [] }] }],
    });

    const data = await runJsonDocs(machine, ['geometry', '--contract-coverage']);

    expect(data).toMatchObject({ result: { origin: 'project-build' } });
    expect(data).not.toHaveProperty('result.projectFolder');
  });

  it.each([
    { functions: [incomplete], rule: 'incomplete-contract' },
    { functions: [], rule: 'no-public-functions' },
  ])('preserves status 3 for $rule without marking a local file', async ({ functions, rule }) =>
  {
    const { machine, folderPath } = await createReader();
    const file = join(folderPath, 'coverage.sarif');

    serveSpecContracts(httpDocument, { ...httpDocument, functions: functions });

    const result = await runOnActions(machine, ['@acme/http', '--fail-on-missing', '--sarif', file]);

    expect(result.exitStatus).toBe(3);
    expect(result.stderr).toContain('::error title=');
    expect(result.stderr).toContain('@acme/http');
    expect(result.stderr).not.toContain('file=');
    expect(parseJsonText(await readFile(file, 'utf8'))).toMatchObject({
      runs: [{
        properties: { exitStatus: 3 },
        results: [{ ruleId: rule, level: 'error', locations: [] }],
      }],
    });
  });

  it('leaves a non-strict selection with no functions clear and writes nothing for a missing path', async () =>
  {
    const { machine, folderPath } = await createReader();
    const path = join(folderPath, 'coverage.sarif');

    serveSpecContracts(httpDocument, { ...httpDocument, functions: [] });

    const result = await runOnActions(machine, ['@acme/http', '--sarif', path]);

    expect(result.exitStatus).toBe(0);
    expect(result.stderr).not.toContain('::warning');
    expect(parseJsonText(await readFile(path, 'utf8'))).toMatchObject({
      runs: [{ properties: { total: 0, exitStatus: 0 }, results: [] }],
    });
    expect(await runJsonDocs(machine, [...args, 'no_such_path', '--sarif', 'missing/gap.sarif'])).toMatchObject({
      ok: false,
      error: { code: 'function-not-found' },
    });
    expect(await readdir(folderPath)).toEqual(['coverage.sarif']);
  });

  it.each([
    ['--sarif', 'report.sarif'],
    ['--format', 'html', '--sarif', 'report.sarif'],
    ['--list', '--sarif', 'report.sarif'],
    ['--contract-coverage', '--sarif='],
    ['--contract-coverage', '--sarif', 'report.sarif', '--output-dir', 'docs'],
    ['--list', '--contract-coverage'],
    ['--contract-coverage', '--format', 'html'],
    ['--contract-coverage', '--overwrite'],
    ['--contract-coverage', '--output-dir', 'docs'],
    ['--fail-on-missing'],
    ['--list', '--fail-on-missing'],
  ])('refuses conflicting options starting with %s before a lookup', async (...options) =>
  {
    const { machine, folderPath } = await createReader();

    expect(await runJsonDocs(machine, ['@acme/http', ...options])).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' },
    });
    expect(fakeRegistry.requests).toEqual([]);
    expect(await readdir(folderPath)).toEqual([]);
  });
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
