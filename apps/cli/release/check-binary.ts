import { deepStrictEqual } from 'node:assert';
import { exec, execFile } from 'node:child_process';
import { cp, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { listenOnFreePort } from '@rattlebell/child-process/free-port';

import { PROGRAM_NAME } from '../src/lib/program-name.ts';
import { PRINT_ANSWER_ARGUMENT } from '../src/update-notice/print-answer.ts';
import { executableName, otherProgramFileNames, unpackBinaryArchive } from './binary-archive.ts';

const runFile = promisify(execFile);
const runShellCommand = promisify(exec);

// What the build of the npm package wrote, which the binary has to behave like.
const npmBundlePath = join(import.meta.dirname, '..', 'dist', 'bell.mjs');
const examplePath = join(import.meta.dirname, '..', '..', '..', 'examples', 'bell_example_greeting');

const workFolderPath = await realpath(await mkdtemp(join(tmpdir(), 'bell-binary-')));
const projectFolderPath = join(workFolderPath, 'project');
const executablePath = join(workFolderPath, executableName);

const options = {
  cwd: projectFolderPath,
  env: {
    // Empty, so neither copy finds a Node.js or another program of this machine. Without the variable, a child on
    // Windows gets the PATH of its parent.
    PATH: '',
    RATTLEBELL_HOME: join(workFolderPath, 'home'),
  },
};

unpackBinaryArchive(workFolderPath);
await cp(examplePath, projectFolderPath, { recursive: true });

const server = createServer((_request, response) =>
{
  response.end('{ "latest": "0.0.0" }');
});
const port = await listenOnFreePort(server);

const argumentLists = [
  ['--version'],
  ['--help'],
  ['completion', 'bash'],
  // Both copies pack in the same folder, so the second replaces the file of the first.
  ['pack', '--overwrite', '--json'],
  [PRINT_ANSWER_ARGUMENT, `http://127.0.0.1:${port}/`],
];

for (const argumentList of argumentLists)
{
  await test(`${PROGRAM_NAME} ${argumentList.join(' ')}`, async () =>
  {
    const expected = await runFile(process.execPath, [npmBundlePath, ...argumentList], options);
    const actual = await runFile(executablePath, argumentList, options);

    deepStrictEqual(actual, expected);
  });
}

await test('the other names start the same bell', async () =>
{
  const expected = await runFile(executablePath, ['--version'], options);

  for (const programFileName of otherProgramFileNames)
  {
    // Through a shell, since Windows starts a .cmd file only there.
    const actual = await runShellCommand(`"${join(workFolderPath, programFileName)}" --version`, options);

    deepStrictEqual(actual, expected);
  }
});

// Not in the hook after of node:test, which runs once the first awaited test ended. A failed test does not throw here.
server.close();
server.closeAllConnections();
await rm(workFolderPath, { recursive: true, force: true });
