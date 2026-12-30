import type { SourceLint } from '@rattlebell/contract/lint-command';
import type { Version } from '@rattlebell/contract/versions';

import { getLintGroupName } from '@rattlebell/contract/lint-command';

import { formatSarif } from './sarif.ts';

export const formatLintSarif = (lints: SourceLint[], bellVersion: Version): string =>
{
  return formatSarif({
    command: 'lint',
    bellVersion: bellVersion,
    findings: lints.map((lint) => ({
      ruleId: lint.name,
      level: getLintGroupName(lint) === 'code' ? 'warning' : 'error',
      message: lint.suggestion === null ? lint.message : `${lint.message}\nSuggestion: ${lint.suggestion}`,
      place: lint.place,
      properties: { subject: lint.subject, compilerLevel: lint.level },
    })),
  });
};
