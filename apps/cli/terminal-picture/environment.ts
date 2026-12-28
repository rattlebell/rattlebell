const passedVariableNames = ['PATH', 'HOME', 'RATTLEBELL_HOME'];

// Where the docker client finds its engine, which bell check runs the compiler in on some machines.
const DOCKER_VARIABLE_PREFIX = 'DOCKER_';

// The environment the session hands bell: what bell and the programs it starts need to run, and nothing that changes
// what bell prints, such as a token, a registry, or a variable of CI.
export const buildSessionEnvironment = (env: Record<string, string>): Record<string, string> =>
{
  const passed = Object.entries(env).filter(([name]) =>
  {
    return passedVariableNames.includes(name) || name.startsWith(DOCKER_VARIABLE_PREFIX);
  });

  return { ...Object.fromEntries(passed), TERM: 'xterm-256color' };
};
