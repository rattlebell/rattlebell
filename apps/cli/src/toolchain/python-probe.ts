import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import type { PythonProbe } from './host.ts';

import { isAbsolute } from 'node:path';

import { buildChildProcessEnv, hasSucceeded, runChildProcess } from '@rattlebell/child-process/child-process';
import { TOOL_PYTHON_MIN_MINOR_VERSION } from '@rattlebell/proof-system/tool-python';

// Written for every Python 3, since an old one has to say its version too.
const PROBE_PROGRAM = `import sys
print("%d.%d.%d" % sys.version_info[:3])
print(sys.executable)`;

const pythonVersionPattern = /^3\.(?<minor>\d+)\.\d+$/u;

const readPythonProbe = (outputLines: string[]): PythonProbe =>
{
  const [versionText, executablePath, ...otherLines] = outputLines;

  if (versionText === undefined || executablePath === undefined || otherLines.length > 0)
  {
    return { kind: 'missing' };
  }

  const minorText = pythonVersionPattern.exec(versionText)?.groups?.['minor'];

  if (minorText === undefined || !isAbsolute(executablePath))
  {
    return { kind: 'missing' };
  }

  return Number(minorText) < TOOL_PYTHON_MIN_MINOR_VERSION
    ? { kind: 'too-old', versionText: versionText }
    : { kind: 'found', executablePath: executablePath };
};

// A `python3` that fails, hangs, or prints anything else runs no tool either, so it counts as missing.
export const loadPythonProbe = async (
  env: Record<string, string>,
  // A program that picks a Python, such as a shim of pyenv, takes a second or two.
  timeout: ChildProcessTimeout = { afterMs: 10_000, graceMs: 1000 },
): Promise<PythonProbe> =>
{
  const outputLines: string[] = [];
  const outcome = await runChildProcess({
    command: ['python3', '-I', '-c', PROBE_PROGRAM],
    folderPath: process.cwd(),
    env: buildChildProcessEnv(env),
    onLine: (stream, line) =>
    {
      if (stream === 'stdout')
      {
        outputLines.push(line);
      }
    },
    timeout: timeout,
  });

  return hasSucceeded(outcome) ? readPythonProbe(outputLines) : { kind: 'missing' };
};
