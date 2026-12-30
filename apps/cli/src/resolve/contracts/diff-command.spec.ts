import { describe, expect, it } from 'vitest';

import { toSpecName, toSpecVersion } from '../../testing/dependency-commands.ts';
import { formatDiffCommand, formatDiffCommandForm } from './diff-command.ts';

describe('formatDiffCommand', () =>
{
  it.each([
    { registry: null, command: 'bell diff @acme/http@1.0.0 @acme/http@1.2.0' },
    {
      registry: 'https://registry.example.com',
      command: 'bell diff --registry https://registry.example.com @acme/http@1.0.0 @acme/http@1.2.0',
    },
  ])('writes $command', ({ registry, command }) =>
  {
    expect(formatDiffCommand({
      name: toSpecName('acme__http'),
      before: toSpecVersion('1.0.0'),
      after: toSpecVersion('1.2.0'),
      registry: registry,
    })).toBe(command);
  });
});

describe('formatDiffCommandForm', () =>
{
  it('stands for any package, with the registry the call needs', () =>
  {
    expect(formatDiffCommandForm('https://registry.example.com')).toBe(
      'bell diff --registry https://registry.example.com <name>@<version> <name>@<version>',
    );
  });
});
