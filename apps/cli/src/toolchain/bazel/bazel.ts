import type {
  ChildProcessEnd,
  ChildProcessLineReporter,
  ChildProcessTimeout,
} from '@rattlebell/child-process/child-process';
import type { BellError, BellResult } from '@rattlebell/contract/errors';

type BazelRun = {
  command: string[];
  // Null runs the command without a bound.
  timeout: ChildProcessTimeout | null;
  onLine: ChildProcessLineReporter;
};

type TrialRun = {
  scriptPath: string;
  scriptArguments: string[];
  onLine: ChildProcessLineReporter;
};

// The Bazel of a verified build: the one of the PATH, or the one of a container.
export type Bazel = {
  // Runs one command of Bazel in the workspace and reports each line; the error says why it never ran.
  run: (bazelRun: BazelRun) => Promise<BellResult<ChildProcessEnd>>;
  // Runs the script Bazel wrote for a trial where Bazel runs, without Bazel; the error names the script.
  runTrial: (trialRun: TrialRun) => Promise<BellResult<ChildProcessEnd>>;
  // The first bytes of a file Bazel names in its events; null for a file that cannot be read.
  loadFileStart: (path: string, byteCount: number) => Promise<Uint8Array | null>;
  // The fault of this machine that ended a command of Bazel or a step of it; null when nothing shows one.
  findHostFault: (params: { end: ChildProcessEnd; failedActionExitCodes: number[]; }) => BellError | null;
  // The fault of this machine that ended a trial; null when nothing shows one.
  findTrialHostFault: (end: ChildProcessEnd) => BellError | null;
  // What the probe of `bazel --version` says where this Bazel runs.
  versionProbe: {
    mismatchFix: string;
    timedOutFix: string;
    reportStderrLine: (line: string) => void;
  };
};
