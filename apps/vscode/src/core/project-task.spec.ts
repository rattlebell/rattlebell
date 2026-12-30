import { describe, expect, it } from 'vitest';

import { buildProjectTaskArguments as buildArguments, findTaskRootProgram, readProjectTask } from './project-task.ts';

const project = {
  folderPath: '/work/my package',
  bellPath: '/tools/my bell',
  macCompilerPath: '',
  registryOrigin: 'https://registry.example',
};

const buildProjectTaskArguments = (
  params: Omit<Parameters<typeof buildArguments>[0], 'task'> & {
    action: unknown;
    bin?: unknown;
    release?: unknown;
    target?: unknown;
  },
): string[] | null =>
{
  const task = readProjectTask({ type: 'rattlebell-project', ...params });

  return task === null ? null : buildArguments({ ...params, task: task });
};

describe('readProjectTask', () =>
{
  it('keeps build options separate from editor settings and a compiler path in a task', () =>
  {
    const task = { type: 'rattlebell-project', action: 'build', bin: 'serve', release: true, target: 'aarch64-darwin' };

    expect(readProjectTask({ ...task, label: 'Build', compiler: '/unused', group: 'build' })).toEqual({
      action: 'build',
      bin: 'serve',
      release: true,
      target: 'aarch64-darwin',
    });
    expect(readProjectTask({ ...task, type: 'shell' })).toBeNull();
    expect(readProjectTask(null)).toBeNull();
  });
});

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

  it('builds a native Mac program with the selected compiler as one argument', () =>
  {
    const compiler = '/Users/test/Rattle Foundation/arm64';
    const build = { ...project, action: 'build', target: 'aarch64-darwin', bin: 'serve', release: true };

    expect(buildProjectTaskArguments({ ...build, macCompilerPath: compiler })).toEqual([
      'build',
      '--release',
      '--target',
      'aarch64-darwin',
      '--compiler',
      compiler,
      '--bin',
      'serve',
      '--registry',
      project.registryOrigin,
    ]);
    expect(buildProjectTaskArguments({ ...project, action: 'build', target: 'aarch64-darwin' })).toEqual([
      'build',
      '--target',
      'aarch64-darwin',
      '--registry',
      project.registryOrigin,
    ]);
  });

  it('keeps the Mac compiler out of Linux builds and tests', () =>
  {
    const settings = { ...project, macCompilerPath: '/my compiler' };

    expect(buildProjectTaskArguments({ ...settings, action: 'build', target: 'x86_64-linux' })).toEqual([
      'build',
      '--target',
      'x86_64-linux',
      '--registry',
      project.registryOrigin,
    ]);
    expect(buildProjectTaskArguments({ ...settings, action: 'build', release: false })).toEqual([
      'build',
      '--registry',
      project.registryOrigin,
    ]);
    expect(buildProjectTaskArguments({ ...settings, action: 'test', release: true, bin: 'serve' })).toEqual([
      'test',
      '--release',
      '--bin',
      'serve',
      '--registry',
      project.registryOrigin,
    ]);
  });

  it.each([
    { target: 'macos' },
    { target: 'aarch64-darwin --release' },
    { target: null },
    { target: ['aarch64-darwin'] },
    { release: 'false' },
    { release: null },
    { action: 'test', target: 'aarch64-darwin' },
    { action: 'check', target: 'x86_64-linux' },
    { action: 'prove', release: true },
    { action: 'fmt --check', release: false },
  ])('refuses unsupported task options instead of dropping them, %j', (change) =>
  {
    expect(buildProjectTaskArguments({ ...project, action: 'build', ...change })).toBeNull();
  });

  it.each([null, 'tools/compiler', '~/rattle', '/path/${command:id}', '/path/\0bad'])(
    'does not fall back to another compiler with an invalid user setting, %j',
    (macCompilerPath) =>
    {
      const build = { ...project, action: 'build', macCompilerPath: macCompilerPath };

      expect(buildProjectTaskArguments({ ...build, target: 'aarch64-darwin' })).toBeNull();
      expect(buildProjectTaskArguments(build)).toEqual(['build', '--registry', project.registryOrigin]);
    },
  );

  it.each([
    { action: 'mutate --list', args: ['mutate', '--list'] },
    { action: 'strength --fail-on-loose', args: ['strength', '--fail-on-loose'] },
  ])('plans $action for the whole project with the chosen registry', ({ action, args }) =>
  {
    const task = { ...project, action: action };

    expect(buildProjectTaskArguments(task)).toEqual([...args, '--registry', project.registryOrigin]);
    expect(buildProjectTaskArguments({ ...task, bin: 'serve' })).toBeNull();
    expect(buildProjectTaskArguments({ ...task, release: true })).toBeNull();
    expect(buildProjectTaskArguments({ ...task, target: 'aarch64-darwin' })).toBeNull();
  });

  it('checks one program without building it or asking for a proof', () =>
  {
    const task = { ...project, action: 'build --check', macCompilerPath: '/my compiler' };

    expect(buildProjectTaskArguments(task)).toEqual(['build', '--check', '--registry', project.registryOrigin]);
    expect(buildProjectTaskArguments({ ...task, bin: 'serve', target: 'x86_64-linux', release: true })).toEqual([
      'build',
      '--check',
      '--release',
      '--target',
      'x86_64-linux',
      '--bin',
      'serve',
      '--registry',
      project.registryOrigin,
    ]);
  });

  it('checks a program with the selected Mac compiler or the locked one', () =>
  {
    const task = { ...project, action: 'build --check', bin: 'serve', target: 'aarch64-darwin' };
    const start = ['build', '--check', '--target', 'aarch64-darwin'];
    const end = ['--bin', 'serve', '--registry', project.registryOrigin];

    expect(buildProjectTaskArguments(task)).toEqual([...start, ...end]);
    expect(buildProjectTaskArguments({ ...task, macCompilerPath: '/my compiler' })).toEqual([
      ...start,
      '--compiler',
      '/my compiler',
      ...end,
    ]);
    expect(buildProjectTaskArguments({ ...task, macCompilerPath: 'relative' })).toBeNull();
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

  it.each([
    'fmt',
    'test --ignored',
    'build --check --bin serve',
    'run',
    'mutate',
    'mutate --list --timeout 1',
    'strength --default-tactic',
    undefined,
    ['build'],
    false,
  ])('takes no other action such as %j', (action) =>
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
