import type { ExecFileException } from 'node:child_process';

import { deepStrictEqual, strictEqual } from 'node:assert';
import { exec, execFile } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { bellProgramNames, PROGRAM_NAME } from '../src/lib/program-name.ts';
import { PRINT_ANSWER_ARGUMENT } from '../src/update-notice/print-answer.ts';
import { unpackBinaryArchive } from './binary-archive.ts';

type ProgramRun = {
  exitCode: ExecFileException['code'] | null;
  stdout: string;
  stderr: string;
};

const isWindows = process.platform === 'win32';
// What the build of the npm package wrote, which the binary has to behave like.
const npmBundlePath = join(import.meta.dirname, '..', 'dist', 'bell.mjs');
const examplePath = join(import.meta.dirname, '..', '..', '..', 'examples', 'bell_example_greeting');

const workFolderPath = await realpath(await mkdtemp(join(tmpdir(), 'bell-binary-')));
const projectFolderPath = join(workFolderPath, 'project');
const executablePath = join(workFolderPath, isWindows ? `${PROGRAM_NAME}.exe` : PROGRAM_NAME);

// Without a PATH, so neither copy finds a Node.js or another program of this machine.
const env: Record<string, string> = { RATTLEBELL_HOME: join(workFolderPath, 'home') };

if (isWindows)
{
  env['SystemRoot'] = process.env['SystemRoot'] ?? 'C:\\Windows';
}

const options = { cwd: projectFolderPath, env: env };

const runProgram = (command: [string, ...string[]]): Promise<ProgramRun> =>
{
  const [programPath, ...programArguments] = command;

  return new Promise((resolve) =>
  {
    execFile(programPath, programArguments, options, (error, stdout, stderr) =>
    {
      resolve({ exitCode: error === null ? 0 : error.code ?? null, stdout: stdout, stderr: stderr });
    });
  });
};

// Through a shell, since Windows starts a .cmd file only there.
const runProgramInShell = (programPath: string, argument: string): Promise<ProgramRun> =>
{
  return new Promise((resolve) =>
  {
    exec(`"${programPath}" ${argument}`, options, (error, stdout, stderr) =>
    {
      resolve({ exitCode: error === null ? 0 : error.code ?? null, stdout: stdout, stderr: stderr });
    });
  });
};

unpackBinaryArchive(workFolderPath);
await cp(examplePath, projectFolderPath, { recursive: true });

const server = createServer((_request, response) =>
{
  response.end('{ "latest": "0.0.0" }');
});

server.listen(0, '127.0.0.1');
await once(server, 'listening');

const address = server.address();

if (address === null || typeof address === 'string')
{
  throw new Error('A server that listens on TCP has an address with a port.');
}

const argumentLists = [
  ['--version'],
  ['--help'],
  ['completion', 'bash'],
  // Both copies pack in the same folder, so the second replaces the file of the first.
  ['pack', '--overwrite', '--json'],
  [PRINT_ANSWER_ARGUMENT, `http://127.0.0.1:${address.port}/`],
];

for (const argumentList of argumentLists)
{
  await test(`${PROGRAM_NAME} ${argumentList.join(' ')}`, async () =>
  {
    const expected = await runProgram([process.execPath, npmBundlePath, ...argumentList]);
    const actual = await runProgram([executablePath, ...argumentList]);

    strictEqual(expected.exitCode, 0, `The npm bundle failed: ${expected.stderr}`);
    deepStrictEqual(actual, expected);
  });
}

await test('the other names start the same bell', async () =>
{
  const expected = await runProgram([executablePath, '--version']);

  for (const programName of bellProgramNames.filter((name) => name !== PROGRAM_NAME))
  {
    const programPath = join(workFolderPath, isWindows ? `${programName}.cmd` : programName);

    deepStrictEqual(await runProgramInShell(programPath, '--version'), expected);
  }
});

// Not in the hook after of node:test, which runs once the first awaited test ended. A failed test does not throw here.
server.close();
server.closeAllConnections();
await rm(workFolderPath, { recursive: true, force: true });
