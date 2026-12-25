import { describe, expect, it } from 'vitest';

import manifest from '../../package.json' with { type: 'json' };
import { findUnsupportedNodeText } from './node-support.ts';

const findManifestText = (nodeVersion: string): string | null =>
{
  return findUnsupportedNodeText({ nodeVersion: nodeVersion, supportedRange: manifest.engines.node });
};

describe('findUnsupportedNodeText', () =>
{
  it.each(['22.15.0', '22.23.1', '24.0.0', '24.21.0', '26.0.0', '27.0.0-nightly20261201abcdef0123'])(
    'finds nothing for Node.js %s, which the package takes',
    (nodeVersion) =>
    {
      expect(findManifestText(nodeVersion)).toBeNull();
    },
  );

  it.each(['18.20.8', '20.19.0', '22.14.0', '23.0.0', '23.11.1'])(
    'names the range and the running version for Node.js %s, which the package does not take',
    (nodeVersion) =>
    {
      expect(findManifestText(nodeVersion)).toContain(
        `bell needs Node.js ${manifest.engines.node}, but runs on Node.js ${nodeVersion}.`,
      );
    },
  );
});
