import type { ReleaseTagCheckReport } from '@rattlebell/release/check-tag-script';

import { join } from 'node:path';

import { readReleaseTagArgument, reportReleaseTagCheck } from '@rattlebell/release/check-tag-script';
import { isHeadOnMain } from '@rattlebell/release/main-branch';
import { loadManifestVersion } from '@rattlebell/release/manifest-version';
import { formatReleaseTagFailure, validateReleaseTag } from '@rattlebell/release/release-tag';

const tag = readReleaseTagArgument('apps/checker/release/check-tag.ts');

const validation = validateReleaseTag({
  tag: tag,
  prefix: 'checker-v',
  manifestVersion: await loadManifestVersion(join(import.meta.dirname, '..', 'package.json')),
  manifestPath: 'apps/checker/package.json',
  isOnMain: isHeadOnMain(),
});

const report: ReleaseTagCheckReport = validation.isReleasable
  ? { isReleasable: true, stepOutput: { name: 'version', value: validation.version } }
  : { isReleasable: false, failureLines: validation.failures.map(formatReleaseTagFailure) };

await reportReleaseTagCheck(report);
