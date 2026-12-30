import { describe, expect, it } from 'vitest';

import { buildProjectTaskArguments } from './project-task.ts';

const project = {
  folderPath: '/work/my package',
  bellPath: '/tools/my bell',
  registryOrigin: 'https://registry.example',
};

describe('buildProjectTaskArguments', () =>
{
  it.each(['build', 'test', 'check', 'prove', 'lint'])('passes %s the chosen registry', (action) =>
  {
    expect(buildProjectTaskArguments({ ...project, action: action })).toEqual([
      action,
      '--registry',
      project.registryOrigin,
    ]);
  });

  it('only checks the format', () =>
  {
    expect(buildProjectTaskArguments({ ...project, action: 'fmt --check' })).toEqual([
      'fmt',
      '--check',
      '--registry',
      project.registryOrigin,
    ]);
  });

  it.each(['fmt', 'test --ignored', 'run', undefined, ['build'], false])('takes no other action such as %j', (action) =>
  {
    expect(buildProjectTaskArguments({ ...project, action: action })).toBeNull();
  });

  it.each([
    { bellPath: '' },
    { registryOrigin: null },
    { bellPath: '${env:BELL}' },
    { folderPath: '/work/${command:id}' },
  ])('skips a task whose settings or folder it cannot pass as written, %j', (change) =>
  {
    expect(buildProjectTaskArguments({ ...project, ...change, action: 'build' })).toBeNull();
  });
});
