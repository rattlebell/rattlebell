import type { SourceLint } from '@rattlebell/contract/lint-command';
import type { Version } from '@rattlebell/contract/versions';

import { getLintGroupName } from '@rattlebell/contract/lint-command';

// Source paths start at the project folder. Never put the absolute path of the checkout into the report.
const toSourceUri = (path: string): string | null =>
{
  const parts = path.split('/');

  if (
    !path.isWellFormed() || path.includes('\\') || /^[a-z]:\//iu.test(path)
    || parts.some((part) => part === '' || part === '.' || part === '..')
  )
  {
    return null;
  }

  return parts.map((part) => encodeURIComponent(part)).join('/');
};

// A compiler message can include a contract or a format string. Braces in SARIF introduce placeholders.
const formatMessage = (lint: SourceLint): string =>
{
  const text = lint.suggestion === null ? lint.message : `${lint.message}\nSuggestion: ${lint.suggestion}`;

  return text.replaceAll('{', '{{').replaceAll('}', '}}');
};

export const formatLintSarif = (lints: SourceLint[], bellVersion: Version): string =>
{
  const names = new Set(lints.map((lint) => lint.name));
  const results = lints.map((lint) =>
  {
    const uri = lint.place === null ? null : toSourceUri(lint.place.path);
    const locations = lint.place === null || uri === null ? [] : [{
      physicalLocation: {
        artifactLocation: { uri: uri, uriBaseId: 'SRCROOT' },
        region: { startLine: lint.place.line, startColumn: lint.place.column },
      },
    }];

    return {
      ruleId: lint.name,
      level: getLintGroupName(lint) === 'code' ? 'warning' : 'error',
      message: { text: formatMessage(lint) },
      locations: locations,
      properties: { subject: lint.subject, compilerLevel: lint.level },
    };
  });

  const report = {
    $schema: 'https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/schemas/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: {
        driver: {
          name: 'bell lint',
          version: bellVersion,
          informationUri: 'https://rattlebell.com/docs/linting',
          rules: [...names].map((name) => ({ id: name })),
        },
      },
      columnKind: 'unicodeCodePoints',
      results: results,
    }],
  };

  return `${JSON.stringify(report, null, 2)}\n`;
};
