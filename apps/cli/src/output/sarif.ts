import type { SourcePlace } from '@rattlebell/contract/checks';
import type { SarifCommand } from '@rattlebell/contract/commands';
import type { Version } from '@rattlebell/contract/versions';

import { commandCatalogue } from '@rattlebell/contract/commands';

type SarifFinding = {
  ruleId: string;
  level: 'warning' | 'error';
  message: string;
  place: SourcePlace | null;
  properties?: Record<string, string | boolean>;
};

// Source paths start at the project folder. Never put the absolute path of the checkout into the report.
export const isProjectSourcePath = (path: string): boolean =>
{
  return path.isWellFormed() && !path.includes('\\') && !/^[a-z]:\//iu.test(path)
    && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
};

const toSourceUri = (path: string): string | null =>
{
  return isProjectSourcePath(path) ? path.split('/').map((part) => encodeURIComponent(part)).join('/') : null;
};

export const formatSarif = (params: {
  command: SarifCommand;
  bellVersion: Version;
  findings: SarifFinding[];
  properties?: Record<string, string | number | boolean>;
}): string =>
{
  const names = new Set(params.findings.map((item) => item.ruleId));
  const results = params.findings.map(({ ruleId, level, place, message, properties }) =>
  {
    const uri = place === null ? null : toSourceUri(place.path);
    const locations = place === null || uri === null ? [] : [{
      physicalLocation: {
        artifactLocation: { uri: uri, uriBaseId: 'SRCROOT' },
        region: { startLine: place.line, startColumn: place.column },
      },
    }];

    return {
      ruleId: ruleId,
      level: level,
      // Braces in SARIF introduce placeholders. Show contracts and format strings literally.
      message: { text: message.replaceAll('{', '{{').replaceAll('}', '}}') },
      locations: locations,
      properties: properties,
    };
  });

  const guide = commandCatalogue[params.command].guide.slug;
  const report = {
    $schema: 'https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/schemas/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: {
        driver: {
          name: `bell ${params.command}`,
          version: params.bellVersion,
          informationUri: `https://rattlebell.com/docs/${guide}`,
          rules: [...names].map((name) => ({ id: name })),
        },
      },
      columnKind: 'unicodeCodePoints',
      results: results,
      properties: params.properties,
    }],
  };

  return `${JSON.stringify(report, null, 2)}\n`;
};
