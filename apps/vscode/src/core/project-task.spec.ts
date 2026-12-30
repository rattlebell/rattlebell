import { describe, expect, it } from 'vitest';

import { buildProjectTaskArguments, findTaskRootProgram } from './project-task.ts';

const project = {
  folderPath: '/work/my package',
  bellPath: '/tools/my bell',
  registryOrigin: 'https://registry.example',
};

describe('findTaskRootProgram', () =>
{
  const manifest = { name: 'acme__serve_http', version: '0.1.0', description: 'A site.', license: 'MIT' };

  it.each(['src/main.rt', 'src/main.rs'])('takes the local name of the program at %s', (root) =>
  {
    expect(findTaskRootProgram(JSON.stringify({ ...manifest, root: root }))).toBe('serve_http');
  });

  it.each([
    JSON.stringify(manifest),
    JSON.stringify({ ...manifest, root: 'src/lib.rt' }),
    JSON.stringify({ ...manifest, name: 'bad-name', root: 'src/main.rt' }),
    JSON.stringify({ ...manifest, root: 'src/domain.rt' }),
    'null',
    '{',
  ])('skips a library or an unreadable manifest, %s', (text) =>
  {
    expect(findTaskRootProgram(text)).toBeNull();
  });
});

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

  it.each([
    { action: 'build', bin: 'serve_http' },
    { action: 'test', bin: '2048' },
  ])('passes the name of a program as one argument to $action', ({ action, bin }) =>
  {
    expect(buildProjectTaskArguments({ ...project, action: action, bin: bin })).toEqual([
      action,
      '--bin',
      bin,
      '--registry',
      project.registryOrigin,
    ]);
  });

  it.each(['check', 'prove', 'lint', 'fmt --check'])('does not turn a named %s into a project task', (action) =>
  {
    expect(buildProjectTaskArguments({ ...project, action: action, bin: 'serve' })).toBeNull();
  });

  it.each(
    ['', 'serve --release', '${command:id}', '../serve', 'serve.js', '@acme/serve', null, ['serve'], true].map((
      bin,
    ) => ({ bin: bin })),
  )(
    'does not drop an invalid name and build everything instead, %j',
    ({ bin }) =>
    {
      expect(buildProjectTaskArguments({ ...project, action: 'build', bin: bin })).toBeNull();
    },
  );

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
