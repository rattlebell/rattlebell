import type { ChildProcessTimeout } from '@rattlebell/child-process/child-process';

import type { PythonProbe } from './host.ts';

import { isAbsolute } from 'node:path';

import { buildChildProcessEnv, gatherChildProcess, hasSucceeded } from '@rattlebell/child-process/child-process';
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

// Prefer the interpreter a person chose, including through a shim. On a Mac the system's python3 can predate the one
// installed beside it as python3.13. Probe each command for its actual version and path.
const pythonCommands = ['python3', 'python3.15', 'python3.14', 'python3.13', 'python3.12', 'python3.11'];

export const loadPythonProbe = async (
  env: Record<string, string>,
  // A program that picks a Python, such as a shim of pyenv, takes a second or two.
  timeout: ChildProcessTimeout = { afterMs: 10_000, graceMs: 1000 },
): Promise<PythonProbe> =>
{
  const deadline = performance.now() + timeout.afterMs;
  const childEnv = buildChildProcessEnv(env);
  let original: PythonProbe = { kind: 'missing' };

  for (const command of pythonCommands)
  {
    const remainingMs = Math.ceil(deadline - performance.now());

    if (remainingMs <= 0)
    {
      break;
    }

    const probe = await gatherChildProcess({
      command: [command, '-I', '-c', PROBE_PROGRAM],
      folderPath: process.cwd(),
      env: childEnv,
      timeout: { afterMs: remainingMs, graceMs: timeout.graceMs },
    });

    if (probe.outcome.kind === 'timed-out' || probe.outcome.kind === 'killed')
    {
      break;
    }

    if (hasSucceeded(probe.outcome))
    {
      const python = readPythonProbe(probe.outputLines);

      if (python.kind === 'found')
      {
        return python;
      }

      if (command === 'python3')
      {
        original = python;
      }
    }
  }

  return original;
};
