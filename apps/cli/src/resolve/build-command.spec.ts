import { describe, expect, it } from 'vitest';

import { getSpecError } from '../testing/bell-result.ts';
import { buildNamedRunCommand, parseBuildCommand, toBuildCall } from './build-command.ts';

describe('toBuildCall', () =>
{
  it.each(
    [
      { name: 'build', mode: 'development', target: 'x86_64-linux', call: 'build' },
      { name: 'run', mode: 'release', target: 'x86_64-linux', call: 'run --release' },
      { name: 'run', mode: 'development', target: 'aarch64-darwin', call: 'run --target aarch64-darwin' },
      { name: 'build', mode: 'release', target: 'aarch64-darwin', call: 'build --release --target aarch64-darwin' },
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
      { mode: 'development', target: 'x86_64-linux', options: {}, words: ['serve'], text: 'bell run serve' },
      {
        mode: 'release',
        target: 'aarch64-darwin',
        options: { registry: 'http://[::1]:3000', package: null },
        words: ['serve'],
        text: `bell run --release --target aarch64-darwin --registry 'http://[::1]:3000' serve`,
      },
      {
        mode: 'development',
        target: 'x86_64-linux',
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

    expect(command).toEqual({ mode: testCase.mode, target: testCase.target, text: testCase.text });
  });
});

describe('parseBuildCommand', () =>
{
  it.each(
    [
      {
        name: 'build',
        options: { release: false, target: null },
        command: { mode: 'development', target: 'x86_64-linux', text: 'bell build' },
      },
      {
        name: 'run',
        options: { release: true, target: 'aarch64-darwin' },
        command: { mode: 'release', target: 'aarch64-darwin', text: 'bell run --release --target aarch64-darwin' },
      },
    ] as const,
  )('answers $command.text for the options of $name', (testCase) =>
  {
    expect(parseBuildCommand(testCase.name, testCase.options)).toEqual({ success: true, value: testCase.command });
  });

  it('refuses a target bell does not know', () =>
  {
    expect(getSpecError(parseBuildCommand('build', { release: true, target: 'arm64-macos' })).code)
      .toBe('invalid-request');
  });
});
