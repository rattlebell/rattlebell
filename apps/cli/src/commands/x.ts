import { resolve } from 'node:path';

import type { CompilerTarget } from '@rattlebell/contract/compilers';
import type { PackageName, ProgramName } from '@rattlebell/contract/names';
import type { Integrity, Version } from '@rattlebell/contract/versions';

import { processEndToExitStatus } from '@rattlebell/child-process/foreground-process';
import { commandCatalogue } from '@rattlebell/contract/commands';
import { buildCandidateContext, buildYoungVersionRule } from '@rattlebell/resolver/version-refusals';

import type { Command } from '../command.ts';
import type { CallOptions } from '../lib/shell-arguments.ts';
import type { ReadyProgram } from '../resolve/published-program.ts';
import type { ReleaseAgeFixes } from '../resolve/resolve.ts';
import type { ProgramRouteKind } from '../toolchain/host.ts';
import type { TakenYoungVersion } from './published-program.ts';

import { refuseArguments } from '../command.ts';
import { formatPackageCall, parsePackageArgument } from '../lib/package-arguments.ts';
import { findRegistryOption } from '../lib/registry.ts';
import { choosePublishedProgram, createOtherWaySearch } from '../resolve/published-program.ts';
import { formatKeptArgumentsClause } from '../resolve/run-choice.ts';
import { isMacCompilerHost, targetToProgramRoute } from '../toolchain/host.ts';
import { runBuiltProgram } from '../toolchain/program-run.ts';
import { buildRunDocumentLoader } from './install.ts';
import {
  bringPublishedPrograms,
  formatProofState,
  getReleaseAgeFixes,
  listTakenYoungVersions,
  loadPublishedPackage,
  loadRunMachine,
} from './published-program.ts';

const COMMAND_TEXT = 'bell x';

export type XResult = ReleaseAgeFixes & {
  name: PackageName;
  version: Version;
  // By name, this one and those below it that are younger than 72 hours.
  youngVersions: TakenYoungVersion[];
  program: ProgramName;
  target: CompilerTarget;
  // native: this machine started the program itself. container: it ran in Docker.
  route: ProgramRouteKind;
  origin: ReadyProgram['origin'];
  // Only for a native build with a compiler the person supplied.
  compilerFolderPath?: string;
  integrity: Integrity;
  path: string;
  // Of the program: its exit code, or 128 plus the number of the signal that ended it.
  exitStatus: number;
};

export const xCommand: Command<'x', XResult> = {
  run: async (input, context) =>
  {
    const argument = parsePackageArgument(input.positionals, commandCatalogue.x.usage);

    if (!argument.success)
    {
      return argument;
    }

    const { compiler, target } = input.options;

    if (compiler === '')
    {
      return refuseArguments('x', '--compiler needs the path of a compiler folder.');
    }

    if (compiler !== null && target !== 'aarch64-darwin')
    {
      return refuseArguments(
        'x',
        'Use --compiler with --target aarch64-darwin to build with an unpacked Mac compiler.',
      );
    }

    if (compiler !== null && !isMacCompilerHost(context.host))
    {
      return {
        success: false,
        error: {
          code: 'host-unsupported',
          message:
            `bell x with --compiler needs a Mac with Apple silicon. This machine is ${context.host.platform}/${context.host.arch}.`,
          fix:
            'Run bell with a Node.js for arm64 on such a Mac, or leave out --target and --compiler to ask for the proved file.',
        },
      };
    }

    const compilerFolderPath = compiler === null ? null : resolve(context.cwd, compiler);

    // The same call but for the options it changes.
    const formatChangedCall = (changes: CallOptions): string =>
    {
      return formatPackageCall({
        context: context,
        commandText: COMMAND_TEXT,
        options: { ...input.options, ...changes },
        ...argument.value,
      });
    };
    const argumentsClause = formatKeptArgumentsClause({ hasProgramArguments: input.programArguments.length > 0 }, 1);
    const machine = await loadRunMachine(context);
    const loaded = await loadPublishedPackage({
      context: context,
      machine: machine,
      candidateContext: buildCandidateContext({
        now: context.now(),
        young: buildYoungVersionRule({
          isYoungTaken: input.options['allow-young'],
          takingCallText: `\`${formatChangedCall({ 'allow-young': true })}\`${argumentsClause}`,
        }),
      }),
      loadDocument: buildRunDocumentLoader(context),
      otherVersionFix: null,
      ...argument.value,
    });

    if (!loaded.success)
    {
      return loaded;
    }

    const { resolved } = loaded.value;
    const programName = choosePublishedProgram({
      resolved: resolved,
      wantedName: input.options.bin,
      registry: findRegistryOption(context),
      formatCall: (name) => formatChangedCall({ bin: name }),
      keptArgumentsClause: argumentsClause,
    });

    if (!programName.success)
    {
      return programName;
    }

    return context.programs.runWithPrograms<XResult>('run', async () =>
    {
      const programs = await bringPublishedPrograms({
        context: context,
        loaded: loaded.value,
        names: [programName.value],
        wantedTarget: target,
        compilerFolderPath: compilerFolderPath,
        isConfirmed: input.options.yes,
        isVersionKept: false,
        commandText: COMMAND_TEXT,
        confirmedCallText: formatChangedCall({ yes: true }),
        findOtherWay: createOtherWaySearch({
          resolved: resolved,
          machine: machine,
          formatRunCall: (_, otherTarget) =>
            formatChangedCall({
              target: otherTarget,
              compiler: otherTarget === 'aarch64-darwin' ? compiler : null,
            }),
        }),
      });

      if (!programs.success)
      {
        return programs;
      }

      const program = programs.value.find((ready) => ready.name === programName.value);

      if (program === undefined)
      {
        throw new Error(`Nothing brought the program ${programName.value} to this machine.`);
      }

      if (program.origin === 'built')
      {
        context.report({
          kind: 'notice',
          text: `${program.name} is ${formatProofState(program.origin)}: this machine built it from its source`,
        });
      }

      const route = targetToProgramRoute(program.target, context.host);
      const end = await runBuiltProgram({
        context: context,
        commandText: COMMAND_TEXT,
        route: route,
        folderPath: context.cwd,
        packageName: resolved.name,
        target: program.target,
        programPath: program.path,
        programArguments: input.programArguments,
      });

      if (!end.success)
      {
        return end;
      }

      return {
        success: true,
        value: {
          name: resolved.name,
          version: resolved.version.version,
          youngVersions: listTakenYoungVersions(resolved),
          ...getReleaseAgeFixes(resolved),
          program: program.name,
          target: program.target,
          route: route.kind,
          origin: program.origin,
          ...(compilerFolderPath === null ? {} : { compilerFolderPath: compilerFolderPath }),
          integrity: program.integrity,
          path: program.path,
          exitStatus: processEndToExitStatus(end.value),
        },
      };
    });
  },
  // Stdout is the one of the program.
  blocks: () => [],
  exitStatus: (result) => result.exitStatus,
};
