import { describe, expect, it } from 'vitest';

import { toSpecName, toSpecVersion } from '../../testing/dependency-commands.ts';
import { formatDiffCommand } from './diff-command.ts';

const http = { name: toSpecName('acme__http'), before: toSpecVersion('1.0.0'), after: toSpecVersion('1.2.0') };

describe('formatDiffCommand', () =>
{
  it.each<{ call: Parameters<typeof formatDiffCommand>[0]; command: string; }>([
    { call: { ...http, registry: null }, command: 'bell diff @acme/http@1.0.0 @acme/http@1.2.0' },
    {
      call: { ...http, registry: 'https://registry.example.com' },
      command: 'bell diff --registry https://registry.example.com @acme/http@1.0.0 @acme/http@1.2.0',
    },
    {
      call: { name: null, before: null, after: null, registry: 'https://registry.example.com' },
      command: 'bell diff --registry https://registry.example.com <name>@<version> <name>@<version>',
    },
  ])('writes $command', ({ call, command }) =>
  {
    expect(formatDiffCommand(call)).toBe(command);
  });
});
