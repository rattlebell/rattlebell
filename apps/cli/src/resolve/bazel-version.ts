import type { BellError } from '@rattlebell/contract/errors';

const VERSION_LINE_PREFIX = 'bazel ';

// An output that is no version line can be long, such as a page of a wrapper; the message quotes only its start.
const QUOTED_OUTPUT_MAX_LENGTH = 200;

// The fix of every fault of the Bazel bell check runs: a missing one and one of another version.
export const BAZELISK_FIX =
  'Install Bazelisk as `bazel` on the PATH, which runs the version that the .bazelversion of the Rattle tree names, then run `bell check` again.';

const quoteOutputLine = (line: string): string =>
{
  return line.length > QUOTED_OUTPUT_MAX_LENGTH ? `${line.slice(0, QUOTED_OUTPUT_MAX_LENGTH)}…` : line;
};

// A wrapper such as Bazelisk may print lines of its own before the line of Bazel, so the last version line counts.
const findPrintedVersion = (versionOutput: string): string | null =>
{
  const lines = versionOutput.split('\n').map((line) => line.trimEnd());
  const versionLine = lines.findLast((line) => line.startsWith(VERSION_LINE_PREFIX));

  if (versionLine === undefined)
  {
    return null;
  }

  return versionLine.slice(VERSION_LINE_PREFIX.length).trim();
};

// The output of `bazel --version` against the .bazelversion of the Rattle tree.
export const findBazelVersionFault = (params: {
  requiredVersionText: string;
  versionOutput: string;
}): BellError | null =>
{
  const requiredVersion = params.requiredVersionText.trim();
  const printedVersion = findPrintedVersion(params.versionOutput);

  if (printedVersion === requiredVersion)
  {
    return null;
  }

  if (printedVersion === null)
  {
    const firstLine = (params.versionOutput.trim().split('\n')[0] ?? '').trimEnd();
    const printed = firstLine === '' ? 'nothing' : `no version line: ${quoteOutputLine(firstLine)}`;

    return {
      code: 'bazel-version-mismatch',
      message: `\`bazel --version\` printed ${printed}; the Rattle tree needs Bazel ${requiredVersion}.`,
      fix: BAZELISK_FIX,
    };
  }

  const quotedVersion = quoteOutputLine(printedVersion);

  return {
    code: 'bazel-version-mismatch',
    message: `\`bazel --version\` printed Bazel ${quotedVersion}; the Rattle tree needs Bazel ${requiredVersion}.`,
    fix: BAZELISK_FIX,
  };
};
