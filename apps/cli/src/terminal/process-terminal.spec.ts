import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';

import { describe, expect, it, onTestFinished } from 'vitest';

import { buildChildProcessEnv } from '@rattlebell/child-process/child-process';
import { startSpecRegistry } from '@rattlebell/child-process/spec-registry.fixtures';
import { MANIFEST_FILE_NAME } from '@rattlebell/contract/manifest';

import { readProcessEnvironment } from '../lib/process-environment.ts';
import { specBellCommand } from '../testing/bell-process.ts';
import { buildSpecCrateManifest } from '../testing/project-crates.ts';
import { answerSpecReleases } from '../testing/published-programs.ts';
import { createTemporaryFolder, createTemporaryFolderOfFiles } from '../testing/temporary-folder.ts';
import { createTerminalWriter } from './process-terminal.ts';

describe('createTerminalWriter', () =>
{
  it('listens once, from the first write, and stops writing after EPIPE', async () =>
  {
    const stream = new PassThrough();
    const write = createTerminalWriter(() => stream);

    expect(stream.listenerCount('error')).toBe(0);
    write('one');
    write(' two');
    expect(stream.listenerCount('error')).toBe(1);
    stream.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' }));
    write(' three');
    stream.end();
    expect(await text(stream)).toBe('one two');
  });

  it('rethrows a write failure when the disk is full', () =>
  {
    const stream = new PassThrough();
    const write = createTerminalWriter(() => stream);
    const error = Object.assign(new Error('disk full'), { code: 'ENOSPC' });

    write('one');
    expect(() => stream.emit('error', error)).toThrow(error);
    stream.end();
  });
});

describe('bell with a closed pipe', { timeout: 60_000 }, () =>
{
  it.each(['stdout', 'stderr'] as const)('finishes an install after the reader of %s is gone', async (pipe) =>
  {
    const registry = await startSpecRegistry(answerSpecReleases('algebra', [{ version: '1.0.0' }]));
    const folderPath = await createTemporaryFolderOfFiles({
      [MANIFEST_FILE_NAME]: JSON.stringify(buildSpecCrateManifest({
        name: 'app',
        root: 'src/lib.rt',
        dependencies: { algebra: '^1.0.0' },
      })),
      'src/lib.rt': '// app\n',
    });
    const [executablePath, ...args] = specBellCommand;
    const child = spawn(executablePath, [...args, '--json', 'install'], {
      cwd: folderPath,
      env: {
        ...buildChildProcessEnv(readProcessEnvironment()),
        CI: '',
        RATTLEBELL_HOME: await createTemporaryFolder(),
        RATTLEBELL_REGISTRY: registry.url,
        RATTLEBELL_UPDATE_NOTICE: 'off',
      },
    });
    const closed = once(child, 'close');

    onTestFinished(async () =>
    {
      child.kill('SIGKILL');
      await closed;
    });

    child.stdin.end();
    child[pipe].destroy();
    const other = await text(pipe === 'stdout' ? child.stderr : child.stdout);

    expect(await closed, other).toEqual([0, null]);
    expect(other).toContain(pipe === 'stdout' ? '"kind":"activity"' : '"ok":true');
    expect(await readFile(join(folderPath, '.rattlebell/crates/algebra/src/lib.rt'), 'utf8')).toBe(
      '// algebra 1.0.0\n',
    );
  });
});
