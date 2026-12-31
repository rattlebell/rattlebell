import { readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CommandContext } from '../command.ts';

import { getSpecValue } from '../testing/bell-result.ts';
import { getSpecRunError, getSpecRunResult } from '../testing/bell-run.ts';
import { runSpecBellInContext } from '../testing/command-run.ts';
import {
  addSpecPrograms,
  breakSpecRecord,
  buildSpecVersionFile,
  getSpecCommandPath,
  getSpecRecordPath,
  runSpecShell,
} from '../testing/kept-programs.ts';
import { createSpecLocalCompiler } from '../testing/local-compiler.ts';
import { setUpSpecMacPackage } from '../testing/mac-build.ts';
import { isPathPresent } from '../testing/path-presence.ts';
import {
  buildSpecYoungFixContent,
  listSpecFileRequests,
  setUpSpecPublishedPackage,
  SPEC_YOUNG_FIELDS,
  SPEC_YOUNG_FIX_LINE,
  specYoungFix,
} from '../testing/published-programs.ts';

const http = buildSpecVersionFile('http', '1.2.0');
const migrate = buildSpecVersionFile('migrate', '1.2.0');
const files = [http, migrate];
const FROM = ['add', '-g', '--from', 'my commands.json'];
const EXPORT = ['ls', '-g', '--export'];

const exportedPackage = (registryUrl: string) =>
{
  return {
    registryUrl: registryUrl,
    name: 'acme__http',
    version: '1.2.0',
    requestedPrograms: { kind: 'named', names: ['migrate'] },
    dependencies: {},
    programs: [{ name: 'migrate', origin: 'proved', integrity: migrate.integrity }],
  };
};

const writeExport = (context: CommandContext, text: string): Promise<void> =>
{
  return writeFile(join(context.cwd, 'my commands.json'), text);
};

describe('bell ls -g --export', () =>
{
  it('prints only portable fields without reading a program, using a registry or writing a record', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: files, token: 'spec-token' });
    const { context, registry } = published;
    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http', bin: 'migrate' }));
    const requestCount = registry.requests.length;
    const path = getSpecRecordPath(published, 'acme__http');
    const before = await readFile(path);
    await unlink(getSpecCommandPath(context, 'migrate'));

    const run = await runSpecBellInContext(context, [...EXPORT, '--offline']);
    const result = { formatVersion: 1, packages: [exportedPackage(registry.url)] };

    expect(run.exitStatus, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(result);
    expect(run.stdout).not.toContain('spec-token');
    expect(run.stdout).not.toContain(dirname(context.cwd));
    expect(getSpecRunResult(await runSpecBellInContext(context, [...EXPORT, '--json']))).toEqual(result);
    expect(registry.requests).toHaveLength(requestCount);
    expect(await readFile(path)).toEqual(before);
    expect(await isPathPresent(getSpecCommandPath(context, 'migrate'))).toBe(false);
  });

  it('writes no partial list when another record cannot be read', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: files });
    getSpecValue(await addSpecPrograms({ context: published.context, argument: '@acme/http' }));
    await breakSpecRecord(published, 'other');

    const run = await runSpecBellInContext(published.context, EXPORT);

    expect(run.exitStatus).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('other');
  });

  it('refuses an ambiguous record or an unfamiliar record name instead of leaving it out', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: files });
    const { context } = published;
    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    const path = getSpecRecordPath(published, 'acme__http');
    const record = await readFile(path, 'utf8');
    await writeFile(path, record.replace('{', '{"version":"1.0.0",'));

    const ambiguous = await runSpecBellInContext(context, EXPORT);

    expect(ambiguous.exitStatus).toBe(1);
    expect(ambiguous.stdout).toBe('');
    await writeFile(path, record);
    await breakSpecRecord(published, 'unknown name');
    const incomplete = await runSpecBellInContext(context, EXPORT);

    expect(incomplete.exitStatus).toBe(1);
    expect(incomplete.stdout).toBe('');
    expect(incomplete.stderr).toContain('unknown name');
  });

  it('exports an empty home without creating a folder', async () =>
  {
    const { context } = await setUpSpecPublishedPackage({ files: files });
    const before = await readdir(dirname(context.cwd));
    const run = await runSpecBellInContext(context, EXPORT);

    expect(run.exitStatus, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ formatVersion: 1, packages: [] });
    expect(await readdir(dirname(context.cwd))).toEqual(before);
  });
});

describe('bell add -g --from', () =>
{
  it('restores a command with a local Mac compiler chosen on the receiving machine', async () =>
  {
    const { published, context, proofSystem } = await setUpSpecMacPackage({
      file: http,
      builtText: '#!/bin/sh\necho local\n',
    });
    const compiler = await createSpecLocalCompiler();
    const portable = {
      ...exportedPackage(published.registry.url),
      requestedPrograms: { kind: 'named', names: ['http'] },
      programs: [{ name: 'http', origin: 'proved', integrity: http.integrity }],
    };

    await writeExport(context, JSON.stringify({ formatVersion: 1, packages: [portable] }));
    const restore = [...FROM, '--compiler', compiler, '--json'];
    const refused = await runSpecBellInContext(context, restore);

    expect(refused.exitStatus).toBe(1);
    expect(refused.stdout).toContain('confirmation-required');
    expect(refused.stdout).toContain('--compiler');
    expect(proofSystem.buildRuns).toEqual([]);
    const run = await runSpecBellInContext(context, [...restore, '--yes']);

    expect(getSpecRunResult(run)).toMatchObject({
      packages: [{ outcome: 'added', compilerFolderPath: compiler, commands: [{ name: 'http', origin: 'built' }] }],
    });
    expect(await runSpecShell(context, 'http')).toBe('local');
    expect(proofSystem.buildRuns).toMatchObject([{ toolchain: { folderPath: compiler } }]);
    expect(published.registry.requests.map((request) => request.path).join('\n')).not.toContain('toolchain');
  });

  it('accepts a --json export and restores every command, including a missing link on a later run', async () =>
  {
    const source = await setUpSpecPublishedPackage({ files: files });
    const target = await setUpSpecPublishedPackage({ files: files });
    const context = { ...target.context, registry: source.context.registry, registryUrl: source.registry.url };
    getSpecValue(await addSpecPrograms({ context: source.context, argument: '@acme/http' }));
    const exported = await runSpecBellInContext(source.context, [...EXPORT, '--json']);
    await writeExport(context, exported.stdout);

    const run = await runSpecBellInContext(context, [...FROM, '--yes']);

    expect(run.exitStatus, run.stderr).toBe(0);
    expect(run.stdout).toContain('Added @acme/http');
    expect(run.stdout).toContain('migrate');
    await unlink(getSpecCommandPath(context, 'http'));
    const repair = await runSpecBellInContext(context, [...FROM, '--json']);

    expect(repair.exitStatus, repair.stdout).toBe(0);
    expect(getSpecRunResult(repair)).toMatchObject({ packages: [{ outcome: 'repaired' }] });
    expect(await isPathPresent(getSpecCommandPath(context, 'http'))).toBe(true);
    expect(listSpecFileRequests(source.registry)).toHaveLength(4);
    expect((await runSpecBellInContext(context, [...EXPORT, '--json'])).stdout).toBe(exported.stdout);
  });

  it('keeps the release age check and the file name in the suggested call', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({ files: files, versionFields: SPEC_YOUNG_FIELDS });
    await writeExport(context, JSON.stringify({ formatVersion: 1, packages: [exportedPackage(registry.url)] }));

    const refused = await runSpecBellInContext(context, [...FROM, '--yes', '--json']);

    expect(refused.exitStatus).toBe(1);
    expect(refused.stdout).toContain('release-age-unmet');
    expect(refused.stdout).toContain(`--from 'my commands.json' --registry ${registry.url} --allow-young`);
    expect(listSpecFileRequests(registry)).toHaveLength(0);
    const allowed = await runSpecBellInContext(context, [...FROM, '--allow-young', '--yes']);

    expect(allowed.exitStatus, allowed.stderr).toBe(0);
    expect(listSpecFileRequests(registry)).toHaveLength(1);
  });

  it('takes a listed version that is a young fix without the option, and names it', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({
      ...buildSpecYoungFixContent(migrate),
      files: files,
    });
    await writeExport(context, JSON.stringify({ formatVersion: 1, packages: [exportedPackage(registry.url)] }));

    const run = await runSpecBellInContext(context, [...FROM, '--yes', '--json']);

    expect(getSpecRunResult(run)).toMatchObject({
      packages: [{ outcome: 'added', version: '1.2.0', youngFixes: [specYoungFix], waitingFixes: [] }],
    });
    expect(run.stderr).toContain(`"Skips the minimum release age: ${SPEC_YOUNG_FIX_LINE}"`);

    const again = await runSpecBellInContext(context, [...FROM, '--json']);

    expect(getSpecRunResult(again)).toMatchObject({
      packages: [{ outcome: 'unchanged', youngFixes: [], waitingFixes: [] }],
    });
  });

  it('leaves other choices alone, even for an export without packages', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({ files: files });
    const before = await readdir(dirname(context.cwd));
    const missing = await runSpecBellInContext(context, [...FROM, '--json']);
    expect(getSpecRunError(missing).code).toBe('invalid-request');
    await writeExport(context, '{"formatVersion":1,"packages":[]}');

    for (const extra of [['--bin', 'http'], ['@acme/http']])
    {
      const mixed = await runSpecBellInContext(context, [...FROM, ...extra, '--json']);

      expect(getSpecRunError(mixed).message).toContain('--from');
    }

    const empty = await runSpecBellInContext(context, FROM);

    expect(empty.exitStatus, empty.stderr).toBe(0);
    expect(empty.stdout).toContain('no programs');
    expect(await readdir(dirname(context.cwd))).toEqual(before);
    expect(registry.requests).toEqual([]);
  });

  it('reports a new combination or proved file without trusting the old bytes as an approval', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({ files: files });
    const entry = {
      ...exportedPackage(registry.url),
      dependencies: { old: '1.0.0' },
      programs: [{ name: 'migrate', origin: 'proved', integrity: http.integrity }],
    };
    await writeExport(context, JSON.stringify({ formatVersion: 1, packages: [entry] }));

    const run = await runSpecBellInContext(context, [...FROM, '--yes', '--json']);

    expect(run.exitStatus, run.stdout).toBe(0);
    expect(getSpecRunResult(run)).toMatchObject({
      packages: [{ outcome: 'added', dependenciesChanged: true, changedProvedFiles: ['migrate'] }],
    });
    const again = await runSpecBellInContext(context, FROM);
    expect(again.stdout).toContain('The proved file of migrate differs');
    expect(again.stdout).toContain('The versions below this package differ');
  });

  it('declines a change to the set of commands before downloading even the first program', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({ files: files });
    const entry = { ...exportedPackage(registry.url), requestedPrograms: { kind: 'every' } };
    await writeExport(context, JSON.stringify({ formatVersion: 1, packages: [entry] }));

    const run = await runSpecBellInContext(context, [...FROM, '--yes']);

    expect(run.exitStatus).toBe(1);
    expect(run.stdout).toContain('do not match');
    expect(listSpecFileRequests(registry)).toHaveLength(0);
    expect(getSpecValue(await context.keptPrograms.loadKeptPackages())).toEqual([]);
  });

  it('restores a named program to a new home, asks for consent there, and runs again without a new download', async () =>
  {
    const source = await setUpSpecPublishedPackage({ files: files });
    const target = await setUpSpecPublishedPackage({ files: files });
    const context = { ...target.context, registry: source.context.registry, registryUrl: source.registry.url };
    getSpecValue(await addSpecPrograms({ context: source.context, argument: '@acme/http', bin: 'migrate' }));
    const snapshot = await runSpecBellInContext(source.context, EXPORT);
    await writeExport(context, snapshot.stdout);

    const unanswered = await runSpecBellInContext(context, [...FROM, '--json']);

    expect(unanswered.exitStatus).toBe(1);
    expect(unanswered.stdout).toContain('confirmation-required');
    expect(getSpecValue(await context.keptPrograms.loadKeptPackages())).toEqual([]);
    expect(listSpecFileRequests(source.registry)).toHaveLength(1);

    const restored = await runSpecBellInContext(context, [...FROM, '--yes', '--json']);

    expect(restored.exitStatus, restored.stdout).toBe(0);
    expect(getSpecRunResult(restored)).toMatchObject({
      packages: [{ name: 'acme__http', version: '1.2.0', outcome: 'added' }],
    });
    expect(await isPathPresent(getSpecCommandPath(context, 'http'))).toBe(false);
    expect((await runSpecBellInContext(context, EXPORT)).stdout).toBe(snapshot.stdout);
    const second = await runSpecBellInContext(context, [...FROM, '--json']);

    expect(second.exitStatus, second.stdout).toBe(0);
    expect(second.stdout).toContain('unchanged');
    expect(listSpecFileRequests(source.registry)).toHaveLength(2);
    expect(await runSpecShell(context, 'migrate')).toBe('migrate 1.2.0');
  });

  it('checks the whole export before claiming a folder or consulting a registry', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({ files: files });
    const entry = exportedPackage(registry.url);
    const before = await readdir(dirname(context.cwd));

    for (
      const bad of [
        '{',
        '{"formatVersion":1,"packages":[],"packages":[]}',
        JSON.stringify({ formatVersion: 2, packages: [] }),
        JSON.stringify({ formatVersion: 1, packages: [entry, entry] }),
        JSON.stringify({ formatVersion: 1, packages: [entry, { ...entry, name: 'another', version: 'latest' }] }),
        JSON.stringify({ formatVersion: 1, packages: [{ ...entry, registryUrl: 'https://example.com/other' }] }),
        JSON.stringify({ formatVersion: 1, packages: [{ ...entry, approved: true }] }),
        JSON.stringify({
          formatVersion: 1,
          packages: [{ ...entry, programs: [...entry.programs, ...entry.programs] }],
        }),
        JSON.stringify({
          formatVersion: 1,
          packages: [{ ...entry, requestedPrograms: { kind: 'every', approved: true } }],
        }),
        JSON.stringify({
          formatVersion: 1,
          packages: [{ ...entry, requestedPrograms: { kind: 'named', names: ['http'] } }],
        }),
        JSON.stringify({ formatVersion: 1, packages: [{ ...entry, requestedPrograms: { kind: 'named', names: [] } }] }),
      ]
    )
    {
      await writeExport(context, bad);
      const run = await runSpecBellInContext(context, [...FROM, '--yes', '--json']);

      expect(getSpecRunError(run).code, run.stdout).toBe('invalid-request');
      expect(run.stdout).toContain('my commands.json');
    }

    expect(registry.requests).toEqual([]);
    expect(await readdir(dirname(context.cwd))).toEqual(before);
  });

  it('preserves a different selection on the new machine and makes no registry request for it', async () =>
  {
    const published = await setUpSpecPublishedPackage({ files: files });
    const { context, registry } = published;
    getSpecValue(await addSpecPrograms({ context: context, argument: '@acme/http' }));
    const requestCount = registry.requests.length;
    const path = getSpecRecordPath(published, 'acme__http');
    const before = await readFile(path);
    await writeExport(context, JSON.stringify({ formatVersion: 1, packages: [exportedPackage(registry.url)] }));

    const run = await runSpecBellInContext(context, [...FROM, '--yes', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(run.stdout).toContain('failed');
    expect(run.stdout).toContain('already');
    expect(registry.requests).toHaveLength(requestCount);
    expect(await readFile(path)).toEqual(before);
  });

  it('declines a foreign registry and still installs the independent package', async () =>
  {
    const { context, registry } = await setUpSpecPublishedPackage({ files: files });
    const elsewhere = await setUpSpecPublishedPackage({ files: files });
    const other = { ...exportedPackage(elsewhere.registry.url), name: 'other' };
    const entry = exportedPackage(registry.url);
    await writeExport(context, JSON.stringify({ formatVersion: 1, packages: [other, entry] }));

    const run = await runSpecBellInContext(context, [...FROM, '--yes', '--json']);

    expect(run.exitStatus).toBe(1);
    expect(getSpecRunResult(run)).toMatchObject({
      packages: [
        { name: 'other', outcome: 'failed', error: { code: 'registry-mismatch' } },
        { name: 'acme__http', outcome: 'added' },
      ],
    });
    expect(elsewhere.registry.requests).toEqual([]);
    expect(await isPathPresent(getSpecCommandPath(context, 'migrate'))).toBe(true);
  });
});
