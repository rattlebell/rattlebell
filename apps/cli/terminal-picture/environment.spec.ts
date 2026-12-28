import { describe, expect, it } from 'vitest';

import { buildSessionEnvironment } from './environment.ts';

describe('buildSessionEnvironment', () =>
{
  it('keeps what bell and the docker client need, and sets the terminal', () =>
  {
    const env = {
      PATH: '/usr/bin',
      HOME: '/home/person',
      RATTLEBELL_HOME: '/tmp/home',
      DOCKER_HOST: 'unix:///tmp/docker.sock',
      DOCKER_CONTEXT: 'colima',
    };

    expect(buildSessionEnvironment({ ...env, TERM: 'dumb' })).toEqual({ ...env, TERM: 'xterm-256color' });
  });

  it('drops every other variable', () =>
  {
    const env = { RATTLEBELL_TOKEN: 'token', RATTLEBELL_REGISTRY: 'https://registry.example', CI: 'true' };

    expect(buildSessionEnvironment(env)).toEqual({ TERM: 'xterm-256color' });
  });
});
