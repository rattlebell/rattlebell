import { describe, expect, it } from 'vitest';

import { getSpecError } from '../testing/bell-result.ts';
import { buildNamedRunCommand, parseBuildCommand, toBuildCall } from './build-command.ts';

describe('toBuildCall', () =>
{
  it.each(
    [
      { name: 'build', mode: 'development', target: 'x86_64-linux', compilerFolderPath: null, call: 'build' },
      { name: 'run', mode: 'release', target: 'x86_64-linux', compilerFolderPath: null, call: 'run --release' },
      {
        name: 'run',
        mode: 'development',
        target: 'aarch64-darwin',
        compilerFolderPath: null,
        call: 'run --target aarch64-darwin',
      },
      {
        name: 'build',
        mode: 'release',
        target: 'aarch64-darwin',
        compilerFolderPath: null,
        call: 'build --release --target aarch64-darwin',
      },
      {
        name: 'run',
        mode: 'development',
        target: 'aarch64-darwin',
        compilerFolderPath: '/a b/rattle',
        call: `run --target aarch64-darwin --compiler '/a b/rattle'`,
      },
    ] as const,
  )('answers $call for $name in $mode for $target', (testCase) =>
  {
    expect(toBuildCall(testCase.name, testCase)).toBe(testCase.call);
  });
});

describe('buildNamedRunCommand', () =>
{
  it.each(
    [
      {
        mode: 'development',
        target: 'x86_64-linux',
        compilerFolderPath: null,
        options: {},
        words: ['serve'],
        text: 'bell run serve',
      },
      {
        mode: 'release',
        target: 'aarch64-darwin',
        compilerFolderPath: '/rattle',
        options: { registry: 'http://[::1]:3000', package: null },
        words: ['serve'],
        text: `bell run --release --target aarch64-darwin --compiler /rattle --registry 'http://[::1]:3000' serve`,
      },
      {
        mode: 'development',
        target: 'x86_64-linux',
        compilerFolderPath: null,
        options: {},
        words: [`it's`, 'a b'],
        text: `bell run 'it'\\''s' 'a b'`,
      },
    ] as const,
  )('answers $text, which a shell reads back as it was called', (testCase) =>
  {
    const command = buildNamedRunCommand({
      variant: testCase,
      options: testCase.options,
      words: [...testCase.words],
    });

    expect(command).toEqual({
      mode: testCase.mode,
      target: testCase.target,
      compilerFolderPath: testCase.compilerFolderPath,
      text: testCase.text,
    });
  });
});

describe('parseBuildCommand', () =>
{
  it.each(
    [
      {
        name: 'build',
        options: { release: false, target: null, compiler: null },
        command: { mode: 'development', target: 'x86_64-linux', compilerFolderPath: null, text: 'bell build' },
      },
      {
        name: 'run',
        options: { release: true, target: 'aarch64-darwin', compiler: null },
        command: {
          mode: 'release',
          target: 'aarch64-darwin',
          compilerFolderPath: null,
          text: 'bell run --release --target aarch64-darwin',
        },
      },
      {
        name: 'build',
        options: { release: false, target: 'aarch64-darwin', compiler: '/work/rattle' },
        command: {
          mode: 'development',
          target: 'aarch64-darwin',
          compilerFolderPath: '/work/rattle',
          text: 'bell build --target aarch64-darwin --compiler /work/rattle',
        },
      },
    ] as const,
  )('answers $command.text for the options of $name', (testCase) =>
  {
    expect(parseBuildCommand(testCase.name, testCase.options)).toEqual({
      success: true,
      value: testCase.command,
    });
  });

  it('refuses a target bell does not know', () =>
  {
    expect(
      getSpecError(parseBuildCommand('build', { release: true, target: 'arm64-macos', compiler: null }))
        .code,
    )
      .toBe('invalid-request');
  });

  it.each([null, 'x86_64-linux'])(
    'refuses a compiler of a folder for the target %s, which the platform proves with',
    (target) =>
    {
      const options = { release: true, target: target, compiler: '/rattle' };

      expect(getSpecError(parseBuildCommand('build', options))).toEqual({
        code: 'invalid-request',
        message: '--compiler takes a compiler for macOS on Apple silicon, and the call builds for x86-64 Linux.',
        fix:
          'Run `bell build --release --target aarch64-darwin --compiler /rattle` on a Mac with Apple silicon, or leave out --compiler to build with the toolchain the project pins.',
      });
    },
  );
});
