import { beforeEach, describe, expect, it } from 'vitest';

import type { Bazel } from './bazel.ts';

import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTemporaryFolder } from '../../testing/temporary-folder.ts';
import { createNativeBazel } from './native.ts';

describe('createNativeBazel', () =>
{
  let workspaceFolderPath: string;
  let bazelFolderPath: string;

  const createSpecBazel = (pathVariable: string): Bazel =>
  {
    return createNativeBazel({
      workspaceFolderPath: workspaceFolderPath,
      env: { PATH: pathVariable },
      timeout: null,
    });
  };

  beforeEach(async () =>
  {
    workspaceFolderPath = await createTemporaryFolder();
    bazelFolderPath = await createTemporaryFolder();
  });

  it('runs the bazel of the PATH in the workspace and reports each line', async () =>
  {
    await writeFile(
      join(bazelFolderPath, 'bazel'),
      `#!/bin/sh
echo "$*" > arguments
echo out
echo err >&2
exit 7
`,
    );
    await chmod(join(bazelFolderPath, 'bazel'), 0o755);

    const bazel = createSpecBazel(bazelFolderPath);
    const lines: string[] = [];
    const end = await bazel.run(['bazel', 'build', '//app:app'], (stream, line) =>
    {
      lines.push(`${stream} ${line}`);
    });

    expect(end).toEqual({ success: true, value: { kind: 'exited', exitCode: 7 } });
    expect(lines.toSorted()).toEqual(['stderr err', 'stdout out']);
    expect(await bazel.loadFileStart(join(workspaceFolderPath, 'arguments'), 100)).toEqual(
      Buffer.from('build //app:app\n'),
    );
  });

  it('answers bazel-not-found with the advice to install Bazelisk when the PATH holds no bazel', async () =>
  {
    const bazel = createSpecBazel(bazelFolderPath);
    const end = await bazel.run(['bazel', '--version'], () => undefined);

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

    expect(await createSpecBazel(bazelFolderPath).loadFileStart(path, 4)).toEqual(
      Buffer.from([0xff, 0x00, 0x0a, 0xc3]),
    );
  });

  it('answers null for a file it cannot read', async () =>
  {
    expect(await createSpecBazel(bazelFolderPath).loadFileStart(join(workspaceFolderPath, 'missing'), 4)).toBeNull();
  });

  it('names no fault of the machine, whatever ended the build', () =>
  {
    const fault = createSpecBazel(bazelFolderPath).findHostFault({
      end: { kind: 'exited', exitCode: 137 },
      failedActionExitCodes: [132, 137],
    });

    expect(fault).toBeNull();
  });
});
