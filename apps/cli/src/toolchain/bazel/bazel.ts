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

// The Bazel of a verified build: the one of the PATH, or the one of a container.
export type Bazel = {
  // Runs one command in the workspace and reports each line; the error says why it never ran.
  run: (bazelRun: BazelRun) => Promise<BellResult<ChildProcessEnd>>;
  // The first bytes of a file Bazel names in its events; null for a file that cannot be read.
  loadFileStart: (path: string, byteCount: number) => Promise<Uint8Array | null>;
  // The fault of this machine that ended a command or a step of it; null when nothing shows one.
  findHostFault: (params: { end: ChildProcessEnd; failedActionExitCodes: number[]; }) => BellError | null;
  // What the probe of `bazel --version` says where this Bazel runs.
  versionProbe: {
    mismatchFix: string;
    timedOutFix: string;
    reportStderrLine: (line: string) => void;
  };
};
