import { readFileSync } from 'node:fs';

// A killed process stays a zombie until its parent reaps it, which the init of a container may do a second or more
// later, though it ended. Where no /proc lists the state of a process, the check reads the signal alone.
const isProcessZombie = (processId: number): boolean =>
{
  try
  {
    const stat = readFileSync(`/proc/${processId}/stat`, 'utf8');
    // The state follows the name in parentheses, which may itself hold a space or a parenthesis.
    const stateIndex = stat.lastIndexOf(')') + 2;

    return stat[stateIndex] === 'Z';
  }
  catch
  {
    return false;
  }
};

export const isProcessRunning = (processId: number): boolean =>
{
  try
  {
    process.kill(processId, 0);
  }
  catch
  {
    return false;
  }

  return !isProcessZombie(processId);
};
