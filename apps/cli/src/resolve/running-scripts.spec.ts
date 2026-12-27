import { describe, expect, it } from 'vitest';

import type { RunningScript } from './running-scripts.ts';

import { scriptNameSchema } from '@rattlebell/contract/names';

import { findScriptChainError, formatRunningScripts, parseRunningScripts } from './running-scripts.ts';

const buildSpecScript = (name: string, projectFolderPath: string = '/work/app'): RunningScript =>
{
  return { projectFolderPath: projectFolderPath, name: scriptNameSchema.parse(name), isInterruptShared: false };
};

describe('parseRunningScripts', () =>
{
  it('answers the scripts formatRunningScripts wrote, in their order', () =>
  {
    const scripts = [
      { ...buildSpecScript('dev'), isInterruptShared: true },
      buildSpecScript('docs:build', '/work/a "b"'),
    ];

    expect(parseRunningScripts(formatRunningScripts(scripts))).toEqual(scripts);
  });

  it.each([
    null,
    '',
    'dev',
    '{}',
    '["dev"]',
    '[{"projectFolderPath":"/work/app","name":"dev"}]',
    '[{"projectFolderPath":"/work/app","name":"-x","isInterruptShared":false}]',
  ])('takes %j for no script', (text) =>
  {
    expect(parseRunningScripts(text)).toEqual([]);
  });
});

describe('findScriptChainError', () =>
{
  it.each([
    { title: 'the first script', running: [] },
    { title: 'another script', running: [buildSpecScript('dev')] },
    { title: 'a script of that name in another project', running: [buildSpecScript('serve', '/work/other')] },
  ])('lets a script start beside $title', ({ running }) =>
  {
    expect(findScriptChainError(running, buildSpecScript('serve'))).toBeNull();
  });

  it('names the chain from the script on that comes back, and the script that calls it', () =>
  {
    const running = [buildSpecScript('all'), buildSpecScript('dev'), buildSpecScript('serve')];

    expect(findScriptChainError(running, buildSpecScript('dev'))).toEqual({
      code: 'invalid-request',
      message: 'The script dev starts itself again: dev → serve → dev.',
      fix:
        'Change the script serve in rattlebell.json, so that it does not run `bell run dev`. Where it means the program dev of the project, let it run `bell run --bin dev`.',
    });
  });

  it('names a script that calls itself', () =>
  {
    expect(findScriptChainError([buildSpecScript('serve')], buildSpecScript('serve'))?.message)
      .toBe('The script serve starts itself again: serve → serve.');
  });
});
