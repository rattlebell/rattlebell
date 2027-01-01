type Command = (argument: string) => Promise<number>;

// Each command loads its own modules alone, so a process of the checker user never loads what reads a credential.
const commands = new Map<string, Command>([
  ['list-crates', async (jobFilePath) =>
  {
    const { listCrates } = await import('./list-crates.ts');

    return listCrates(jobFilePath);
  }],
  ['prove', async (jobFilePath) =>
  {
    const { provePackage } = await import('./prove-package.ts');

    return provePackage(jobFilePath);
  }],
  ['prepare-toolchain', async (compilerKeyText) =>
  {
    const { prepareToolchain } = await import('./prepare-toolchain.ts');

    return prepareToolchain(compilerKeyText);
  }],
]);

// Without a command this program is the runner, which is root and holds the credentials of the task. It starts itself
// again as the checker user with the commands list-crates and prove.
const runCommand = async (commandName: string | null, argument: string | null): Promise<number> =>
{
  if (commandName === null)
  {
    const { runCheckCommand } = await import('./check/command.ts');

    return runCheckCommand([process.execPath, import.meta.filename]);
  }

  const command = commands.get(commandName);

  if (command === undefined || argument === null)
  {
    process.stderr.write(
      'Usage: checker.mjs [list-crates <job file> | prove <job file> | prepare-toolchain <compiler key>]\n',
    );

    return 1;
  }

  return command(argument);
};

// The checker user reads what root writes, such as the toolchain, and changes none of it, whatever umask the container
// starts with.
process.umask(0o022);
process.exitCode = await runCommand(process.argv[2] ?? null, process.argv[3] ?? null);
