import { beforeEach, describe, expect, it } from 'vitest';

import type { Bazel } from './bazel.ts';

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createSpecProgram } from '../../testing/program.ts';
import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { createNativeBazel } from './native.ts';

describe('createNativeBazel', () =>
{
  let workspaceFolderPath: string;

  const createSpecBazel = (pathVariable: string): Bazel =>
  {
    return createNativeBazel({
      workspaceFolderPath: workspaceFolderPath,
      env: { PATH: pathVariable },
      commandText: 'bell check',
    });
  };

  beforeEach(async () =>
  {
    workspaceFolderPath = await createTemporaryFolder();
  });

  it('runs the bazel of the PATH in the workspace and reports each line', async () =>
  {
    const bazelFolderPath = await createSpecProgram(
      'bazel',
      `echo "$*" > arguments
echo out
echo err >&2
exit 7
`,
    );
    const bazel = createSpecBazel(bazelFolderPath);
    const lines: string[] = [];
    const end = await bazel.run({
      command: ['bazel', 'build', '//app:app'],
      timeout: null,
      onLine: (stream, line) =>
      {
        lines.push(`${stream} ${line}`);
      },
    });

    expect(end).toEqual({ success: true, value: { kind: 'exited', exitCode: 7 } });
    expect(lines.toSorted()).toEqual(['stderr err', 'stdout out']);
    expect(await bazel.loadFileStart(join(workspaceFolderPath, 'arguments'), 100)).toEqual(
      Buffer.from('build //app:app\n'),
    );
  });

  it('stops a run at the timeout of that run', async () =>
  {
    const bazel = createSpecBazel(await createSpecProgram('bazel', 'exec /bin/sleep 30\n'));
    const end = await bazel.run({
      command: ['bazel', 'build'],
      timeout: { afterMs: 50, graceMs: 1000 },
      onLine: () => undefined,
    });

    expect(end).toMatchObject({ success: true, value: { kind: 'timed-out' } });
  });

  it('answers bazel-not-found with the advice to install Bazelisk when the PATH holds no bazel', async () =>
  {
    const bazel = createSpecBazel('/nowhere');
    const end = await bazel.run({ command: ['bazel', '--version'], timeout: null, onLine: () => undefined });

    expect(end).toEqual({
      success: false,
      error: {
        code: 'bazel-not-found',
        message: 'bell check could not start `bazel` from the PATH: the system answered ENOENT.',
        fix:
          'Install Bazelisk as `bazel` on the PATH, which runs the version that the .bazelversion of the Rattle tree names, then run `bell check` again.',
      },
    });
    expect(bazel.versionProbe.mismatchFix).toBe(end.success ? null : end.error.fix);
  });

  it('reads the first bytes of a file that are no UTF-8 unchanged', async () =>
  {
    const path = join(workspaceFolderPath, 'stderr');

    await writeFile(path, Buffer.from([0xff, 0x00, 0x0a, 0xc3, 0x28]));

    expect(await createSpecBazel('/nowhere').loadFileStart(path, 4)).toEqual(
      Buffer.from([0xff, 0x00, 0x0a, 0xc3]),
    );
  });

  it('answers null for a file it cannot read', async () =>
  {
    expect(await createSpecBazel('/nowhere').loadFileStart(join(workspaceFolderPath, 'missing'), 4)).toBeNull();
  });

  it('names no fault of the machine, whatever ended the build', () =>
  {
    const fault = createSpecBazel('/nowhere').findHostFault({
      end: { kind: 'exited', exitCode: 137 },
      failedActionExitCodes: [132, 137],
    });

    expect(fault).toBeNull();
  });
});
