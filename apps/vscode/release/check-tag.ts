import type { ReleaseTagCheckReport } from '@rattlebell/release/check-tag-script';

import { join } from 'node:path';

import { readScriptArguments } from '@rattlebell/release/check-script';
import { reportReleaseTagCheck } from '@rattlebell/release/check-tag-script';
import { isHeadOnMain } from '@rattlebell/release/main-branch';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';
import { formatReleaseTagFailure, validateReleaseTag } from '@rattlebell/release/release-tag';

const [tag] = readScriptArguments('apps/vscode/release/check-tag.ts', ['tag']);

const validation = validateReleaseTag({
  tag: tag,
  prefix: 'vscode-v',
  manifestVersion: await loadManifestVersion(join(import.meta.dirname, '..', 'package.json')),
  manifestPath: 'apps/vscode/package.json',
  isOnMain: isHeadOnMain(),
});

const report: ReleaseTagCheckReport = validation.isReleasable
  ? { isReleasable: true, stepOutputs: {} }
  : { isReleasable: false, failureLines: validation.failures.map(formatReleaseTagFailure) };

await reportReleaseTagCheck(report);
