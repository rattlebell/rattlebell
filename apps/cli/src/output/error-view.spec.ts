import { describe, expect, it } from 'vitest';

import type { BellError } from '@rattlebell/contract/errors';

import { drawSpecPerson } from '../testing/drawn-output.ts';
import { buildErrorBlocks } from './error-view.ts';

const drawSpecError = (
  error: BellError,
  options: { command?: string; isVerbose?: boolean; } = {},
): string =>
{
  return drawSpecPerson(
    (reader) => buildErrorBlocks({ error: error, view: null, command: options.command ?? 'build', reader: reader }),
    { isVerbose: options.isVerbose ?? false, platform: 'darwin' },
  );
};

const dockerError: BellError = {
  code: 'docker-not-running',
  message: '`docker version` exited with the code 1',
  fix: 'Start Docker and wait for it. Then run `bell build` again.',
};

describe('buildErrorBlocks', () =>
{
  it.each(
    [
      { code: 'docker-not-running', headline: 'Docker is not ready' },
      { code: 'docker-not-found', headline: 'Docker is not installed' },
    ] as const,
  )('gives $code a headline, its own fix, and the command to run again', ({ code, headline }) =>
  {
    expect(drawSpecError({ ...dockerError, code: code })).toBe(`
  ✗ ${headline}
    Start Docker and wait for it. Then run b build again.

  Next   b build
`);
  });

  it('shows the message and the fix too with --verbose', () =>
  {
    expect(drawSpecError(dockerError, { isVerbose: true })).toBe(`
  ✗ Docker is not ready
    Start Docker and wait for it. Then run b build again.

  docker version exited with the code 1
  Start Docker and wait for it. Then run b build again.

  Next   b build
`);
  });

  it('gives a code without an entry its message, and its fix below', () =>
  {
    expect(drawSpecError({
      code: 'build-failed',
      message: `The compiler rejects the sources of the project:
  hello src/main.rt:3:5: mismatched types
    expected u32`,
      fix: 'Fix each error at the place it names, then run `bell build` again.',
    })).toBe(`
  ✗ The compiler rejects the sources of the project
      hello src/main.rt:3:5: mismatched types
        expected u32

  Fix each error at the place it names, then run b build again.
`);
  });

  it('shows the message of not-installed, which names both versions', () =>
  {
    expect(drawSpecError({
      code: 'not-installed',
      message: 'rattlebell.lock locks packages the project does not hold: geometry 1.2.0 (installed: 1.0.0).',
      fix: 'Run `bell install` in /work/app, then run `bell build` again.',
    })).toBe(`
  ✗ The project needs an install
    rattlebell.lock locks packages the project does not hold: geometry 1.2.0 (installed: 1.0.0).

  Next   b install
`);
  });

  it('names --offline to a person without a network, and what a run offline cannot see', () =>
  {
    const drawn = drawSpecError({
      code: 'registry-unreachable',
      message: 'The registry did not answer at https://r.test.',
      fix: 'Check the network connection, then run the command again.',
    }, { command: 'install' });

    expect(drawn.replaceAll(/\s+/gu, ' ')).toContain(
      'With --offline bell takes what this machine holds, but cannot see a refusal or a yank that came after the last load',
    );
    expect(drawn).toContain('Next   b install\n');
  });

  // The code also stands for a host behind the registry, such as the storage of an upload, and for a wrong clock.
  it('blames no host for a connection that failed, and shows the own fix of the error', () =>
  {
    const drawn = drawSpecError({
      code: 'registry-unreachable',
      message: 'By the clock of this machine, a certificate on the way is not valid.',
      fix: 'Set the clock of this machine to the right time, then run the command again.',
    }, { command: 'publish' });

    expect(drawn).toContain('✗ A connection failed\n');
    expect(drawn.replaceAll(/\s+/gu, ' ')).toContain(
      'By the clock of this machine, a certificate on the way is not valid. Set the clock of this machine to the right time, then run the command again. With --offline',
    );
  });

  it.each<BellError>([
    {
      code: 'docker-run-failed',
      message: 'The image is not on this machine.',
      fix: 'Run `bell build`, then run `bell run serve` again.',
    },
    {
      code: 'toolchain-not-installed',
      message: 'The store does not hold the toolchain.',
      fix: 'Run `bell toolchain install --target aarch64-darwin`, then run `bell run serve` again.',
    },
  ])('keeps the fix of $code, which differs from case to case', (error) =>
  {
    const drawn = drawSpecError(error, { command: 'run serve' });

    expect(drawn).toContain(error.fix.replaceAll('`', '').replaceAll('bell ', 'b '));
    expect(drawn).not.toContain('Next');
  });

  it.each([
    { command: 'install', next: 'b install --no-frozen-lockfile' },
    { command: 'toolchain install --proof-kit', next: 'b toolchain install --no-frozen-lockfile' },
  ])('names after $command the command that may write the lockfile', (example) =>
  {
    const error: BellError = { code: 'lockfile-frozen', message: 'It no longer fits.', fix: 'Run it.' };

    expect(drawSpecError(error, { command: example.command })).toContain(`Next   ${example.next}\n`);
  });
});
