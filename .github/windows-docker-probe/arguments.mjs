// Hands awkward arguments to a container through docker.exe, and compares what arrives.
import { spawnSync } from 'node:child_process';

const sent = [
  'a b',
  `it's`,
  'say "hi"',
  '*',
  '^1.0.0',
  '%PATH%',
  '$HOME',
  String.raw`C:\new\\`,
  String.raw`\"`,
  '',
  'ü→',
  'two\nlines',
];
const program = 'import json, sys; print(json.dumps(sys.argv[1:]))';
const run = spawnSync('docker', [
  ...['run', '--rm', '--entrypoint', '/usr/bin/python3', process.argv[2], '-I', '-c', program],
  ...sent,
], { encoding: 'utf8' });

console.log(run.status, run.stderr);
console.log('arguments arrive as sent:', JSON.stringify(JSON.parse(run.stdout)) === JSON.stringify(sent), run.stdout);

const long = spawnSync('docker', ['version', 'x'.repeat(33_000)], { encoding: 'utf8' });

console.log('a command line of 33000 characters:', long.error?.code ?? long.status);
