import { buildInstallScriptCommand } from '@rattlebell/contract/site';
import { isVersionSatisfying, rangeSchema, versionSchema } from '@rattlebell/contract/versions';

// null for a Node.js the range takes. A nightly or a release candidate counts as the release it leads to, as npm counts
// it when it checks the engines of a package.
export const findUnsupportedNodeText = (params: {
  nodeVersion: string;
  supportedRange: string;
  platform: string;
}): string | null =>
{
  const releaseVersion = versionSchema.parse(params.nodeVersion.replace(/-.*$/u, ''));

  if (isVersionSatisfying(releaseVersion, rangeSchema.parse(params.supportedRange)))
  {
    return null;
  }

  const installCommand = buildInstallScriptCommand(params.platform);

  return `bell needs Node.js ${params.supportedRange}, but runs on Node.js ${params.nodeVersion}.
Install a Node.js of that range, or install bell with a Node.js of its own: ${installCommand}
`;
};
