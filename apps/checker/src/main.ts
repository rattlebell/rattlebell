// Without a command this program is the runner, which is root and holds the credentials of the task. It starts itself
// again as the checker user with the command prove. Each command loads its own modules alone, so the prover process
// never loads what reads a credential.
const runCommand = async (commandName: string | undefined, argument: string | undefined): Promise<number> =>
{
  if (commandName === undefined)
  {
    const { runCheckCommand } = await import('./check-command.ts');

    return runCheckCommand([process.execPath, import.meta.filename]);
  }

  if (commandName === 'prove' && argument !== undefined)
  {
    const { provePackage } = await import('./prove-package.ts');

    await provePackage(argument);

    return 0;
  }

  if (commandName === 'prepare-toolchain' && argument !== undefined)
  {
    const { prepareToolchain } = await import('./prepare-toolchain.ts');

    return prepareToolchain(argument);
  }

  process.stderr.write(`Usage: checker.mjs [prove <job file> | prepare-toolchain <compiler key>]
`);

  return 1;
};

process.exitCode = await runCommand(process.argv[2], process.argv[3]);
