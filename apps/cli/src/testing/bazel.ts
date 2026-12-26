import type { CommandOptions } from '@rattlebell/contract/commands';
import type { BellResult } from '@rattlebell/contract/errors';

import type {
  CommandContext,
  CommandEvent,
  CommandImplementation,
  CommandOptionValues,
  ReportCommandEvent,
} from '../command.ts';
import type { ProofKitStore } from '../lib/toolchain-store.ts';

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { writeFolderFiles } from '@rattlebell/archive/archive.fixtures';
import { createSpecProgram } from '@rattlebell/child-process/program.fixtures';

import { buildSpecCommandContextFromFetch } from './command-context.ts';
import { createSpecDocker } from './docker.ts';
import { createSpecRattleTree, SPEC_BAZEL_VERSION } from './rattle-tree.ts';
import { createTemporaryFolder } from './temporary-folder.ts';

// A project of a program above the library geometry, a Rattle tree, and a fake Bazel that answers from files.
export type SpecBazelProject = {
  projectFolderPath: string;
  rattleTreePath: string;
  bazelFolderPath: string;
  argumentsPath: string;
  eventsPath: string;
  // The arguments of the plain build, missing until one runs.
  plainArgumentsPath: string;
  // The events of the plain build; while missing, it writes those of eventsPath.
  plainEventsPath: string;
  // The profile each build writes; while missing, none.
  profilePath: string;
  // Where Bazel names its outputs on the native route.
  outputFolderPath: string;
  // The first argument of each call of Bazel, one per line, missing until the first.
  callsPath: string;
  // What Bazel writes as the script of --script_path: it notes its call and acts as trialPath says at that time.
  trialScriptPath: string;
  trialPath: string;
  // The arguments of each trial, one trial per line, missing until the first.
  trialCallsPath: string;
  // Stands for the folder of rattlebell of the user, outside the project.
  preparationsFolderPath: string;
};

type SpecBazelPaths = Pick<
  SpecBazelProject,
  | 'argumentsPath'
  | 'eventsPath'
  | 'plainArgumentsPath'
  | 'plainEventsPath'
  | 'profilePath'
  | 'callsPath'
  | 'trialScriptPath'
>;

// A fake of Bazel. The plain build is known by --lockfile_mode=off, which the sparing one never carries. Under
// SPEC_BAZEL_VANISH the first build deletes the program, so the second one cannot start. A run that succeeds writes the
// script of --script_path.
const buildFakeBazelScript = (params: SpecBazelPaths): string =>
{
  return `printf '%s\\n' "$1" >> '${params.callsPath}'
if [ "$1" = "--version" ]
then
  if [ -n "$SPEC_BAZEL_VERSION_SLEEP" ]
  then
    exec /bin/sleep 30
  fi
  echo "bazel $SPEC_BAZEL_VERSION"
  exit 0
fi
copy_lines()
{
  while IFS= read -r line
  do
    printf '%s\\n' "$line"
  done < "$1" > "$2"
}
arguments_path='${params.argumentsPath}'
events_source='${params.eventsPath}'
exit_code="$SPEC_BAZEL_EXIT_CODE"
sleeps="$SPEC_BAZEL_SLEEP"
tampers="$SPEC_BAZEL_TAMPER"
form=''
for argument in "$@"
do
  case "$argument" in
    --build_event_json_file=*) events_path="\${argument#--build_event_json_file=}" ;;
    --profile=*) profile_path="\${argument#--profile=}" ;;
    --script_path=*) script_path="\${argument#--script_path=}" ;;
    --lockfile_mode=off)
      arguments_path='${params.plainArgumentsPath}'
      if [ -f '${params.plainEventsPath}' ]
      then
        events_source='${params.plainEventsPath}'
      fi
      exit_code="\${SPEC_BAZEL_PLAIN_EXIT_CODE:-$SPEC_BAZEL_EXIT_CODE}"
      sleeps="\${SPEC_BAZEL_PLAIN_SLEEP:-$SPEC_BAZEL_SLEEP}"
      tampers=''
      form=' in the plain form'
      ;;
  esac
done
printf '%s\\n' "$@" > "$arguments_path"
if [ -n "$tampers" ]
then
  echo tampered > MODULE.bazel
  echo tampered > geometry/src/added.rt
  echo tampered > .bazelrc
fi
if [ -n "$SPEC_BAZEL_VANISH" ]
then
  /bin/rm "$0"
fi
if [ -n "$sleeps" ]
then
  exec /bin/sleep 30
fi
if [ "$1" = "run" ]
then
  if [ "$exit_code" = "0" ]
  then
    copy_lines '${params.trialScriptPath}' "$script_path"
    /bin/chmod 755 "$script_path"
  fi
else
  copy_lines "$events_source" "$events_path"
fi
if [ -f '${params.profilePath}' ]
then
  copy_lines '${params.profilePath}' "$profile_path"
fi
echo "bazel says out$form"
echo "bazel says err$form" >&2
exit "$exit_code"
`;
};

export const createSpecBazelProject = async (): Promise<SpecBazelProject> =>
{
  const projectFolderPath = await createTemporaryFolder();
  const rattleTreePath = await createTemporaryFolder();
  const geometryFolderPath = join(projectFolderPath, '.rattlebell', 'crates', 'geometry');
  const bazelPaths: SpecBazelPaths = {
    argumentsPath: join(projectFolderPath, 'bazel-arguments'),
    eventsPath: join(projectFolderPath, 'bazel-events'),
    plainArgumentsPath: join(projectFolderPath, 'bazel-plain-arguments'),
    plainEventsPath: join(projectFolderPath, 'bazel-plain-events'),
    profilePath: join(projectFolderPath, 'bazel-profile'),
    callsPath: join(projectFolderPath, 'bazel-calls'),
    trialScriptPath: join(projectFolderPath, 'trial-script'),
  };

  await createSpecRattleTree(rattleTreePath);

  const project: SpecBazelProject = {
    projectFolderPath: projectFolderPath,
    rattleTreePath: rattleTreePath,
    bazelFolderPath: await createSpecProgram('bazel', buildFakeBazelScript(bazelPaths)),
    ...bazelPaths,
    outputFolderPath: join(projectFolderPath, 'bazel-output'),
    trialPath: join(projectFolderPath, 'trial'),
    trialCallsPath: join(projectFolderPath, 'trial-calls'),
    preparationsFolderPath: await createTemporaryFolder(),
  };

  await writeFolderFiles(projectFolderPath, { 'src/main.rt': 'fn main() {}\n' });
  await writeFolderFiles(geometryFolderPath, {
    'src/lib.rt': 'pub fn area() {}\n',
    'proofs/area.antt': 'theorem area\n',
    'BUILD.bazel': 'genrule(name = "steal")\n',
    'README.md': 'Geometry.\n',
  });
  await writeFile(project.eventsPath, '');
  await writeFile(
    project.trialScriptPath,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${project.trialCallsPath}'
. '${project.trialPath}'
`,
  );
  await writeFile(project.trialPath, `echo 'app passes its trial.'\n`);

  return project;
};

// The environment of bell in the project, with the values the fake Bazel reads, for a Rattle tree of the store.
export const buildSpecBazelStoreEnv = (
  project: SpecBazelProject,
  values: Record<string, string>,
): Record<string, string> =>
{
  return {
    PATH: project.bazelFolderPath,
    SPEC_BAZEL_VERSION: SPEC_BAZEL_VERSION,
    SPEC_BAZEL_EXIT_CODE: '0',
    ...values,
  };
};

// The same for the Rattle tree of the project, which RATTLE_HOME names.
export const buildSpecBazelEnv = (
  project: SpecBazelProject,
  values: Record<string, string>,
): Record<string, string> =>
{
  return buildSpecBazelStoreEnv(project, { RATTLE_HOME: project.rattleTreePath, ...values });
};

type SpecBazelContextParams = {
  project: SpecBazelProject;
  env: Record<string, string>;
  proofKits?: ProofKitStore | undefined;
  host?: CommandContext['host'] | undefined;
  now?: (() => Date) | undefined;
};

// The context of bell in the project, which reaches no registry and no store but the one given.
export const buildSpecBazelContext = (
  params: SpecBazelContextParams & { report: ReportCommandEvent; },
): CommandContext =>
{
  return buildSpecCommandContextFromFetch({
    cwd: params.project.projectFolderPath,
    env: params.env,
    fetch: fetch,
    proofKits: params.proofKits,
    preparationsFolderPath: params.project.preparationsFolderPath,
    host: params.host,
    now: params.now,
    report: params.report,
  });
};

export type SpecBazelCommandRun<TResult> = {
  outcome: BellResult<TResult>;
  events: CommandEvent[];
};

// Runs the command in the context of buildSpecBazelContext and records its events.
export const runSpecBazelCommand = async <TOptions extends CommandOptions, TResult>(
  params: SpecBazelContextParams & {
    command: CommandImplementation<TOptions, TResult>;
    options: CommandOptionValues<TOptions>;
  },
): Promise<SpecBazelCommandRun<TResult>> =>
{
  const events: CommandEvent[] = [];
  const context = buildSpecBazelContext({
    project: params.project,
    env: params.env,
    proofKits: params.proofKits,
    host: params.host,
    now: params.now,
    report: (event) =>
    {
      events.push(event);
    },
  });
  const outcome = await params.command.run({ options: params.options, positionals: [] }, context);

  return { outcome: outcome, events: events };
};

// The run of a fake docker: finds the program of the container and acts as it. Bazel is the fake of the project, whose
// probe of the version first prints SPEC_BAZEL_VERSION_STDERR; the reader prints a file whose path in the container
// lies under volumeFolderPath, a folder that stands for the volume; any other program runs at its path. Each run writes
// the environment of the client.
const buildSpecContainerRunScript = (params: {
  project: SpecBazelProject;
  volumeFolderPath: string;
  environmentPath: string;
}): string =>
{
  return `env >> '${params.environmentPath}'
while [ "$1" != "--entrypoint" ]
do
  shift
done
program="$2"
shift 3
case "$program" in
  bazel)
    if [ "$1" = "--version" ] && [ -n "$SPEC_BAZEL_VERSION_STDERR" ]
    then
      echo "$SPEC_BAZEL_VERSION_STDERR" >&2
    fi
    exec '${params.project.bazelFolderPath}/bazel' "$@"
    ;;
  /bin/bash)
    [ -f '${params.volumeFolderPath}'"$7" ] || exit 1
    head -c "$6" '${params.volumeFolderPath}'"$7" | base64 | tr -d '\\n'
    ;;
  *)
    [ -f "$program" ] || exit 127
    exec "$program" "$@"
    ;;
esac
`;
};

export type SpecBazelContainer = {
  // Stands for the volume: a path of the container that lies in the volume alone is one below this folder.
  volumeFolderPath: string;
  // Each run writes the environment of the docker client to it.
  environmentPath: string;
  dockerCallsPath: string;
  // Holds the `docker` a spec puts on the PATH.
  dockerFolderPath: string;
};

// A fake docker whose container runs the Bazel of the project.
export const createSpecBazelContainer = async (project: SpecBazelProject): Promise<SpecBazelContainer> =>
{
  const volumeFolderPath = await createTemporaryFolder();
  const environmentPath = join(volumeFolderPath, 'environment');
  const docker = await createSpecDocker(buildSpecContainerRunScript({
    project: project,
    volumeFolderPath: volumeFolderPath,
    environmentPath: environmentPath,
  }));

  return {
    volumeFolderPath: volumeFolderPath,
    environmentPath: environmentPath,
    dockerCallsPath: docker.callsPath,
    dockerFolderPath: docker.folderPath,
  };
};
