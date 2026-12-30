import type { PackageName } from '@rattlebell/contract/names';
import type { TestAnswer, TestAnswerTarget, TestResult } from '@rattlebell/contract/test-command';

import { formatPackageDisplayName } from '@rattlebell/contract/names';
import { cutMessage } from '@rattlebell/contract/reported-text';

import { formatFailureOrigin } from './test-report.ts';

// XML 1.0 cannot represent every character a test can print, even with character references.
// A literal carriage return would be read back as a line feed.
const escapeXml = (text: string): string =>
{
  return text.toWellFormed()
    .replaceAll(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu, '\uFFFD')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\r', '&#13;');
};

// A reader also turns a literal tab or line feed into a space in an attribute.
const attribute = (text: string): string =>
{
  return escapeXml(text).replaceAll('\n', '&#10;').replaceAll('\t', '&#9;');
};

const formatClassName = (name: PackageName, target: TestAnswerTarget): string =>
{
  const path = `${name}.${target.kind}`;

  return 'name' in target ? `${path}.${target.name}` : path;
};

const listDetails = (name: PackageName, test: TestAnswer): string[] =>
{
  switch (test.outcome)
  {
    case 'passed':
      return [];
    case 'left-out':
      return test.reason === null
        ? ['<skipped/>']
        : [`<skipped message="${attribute(test.reason)}">${escapeXml(test.reason)}</skipped>`];
    case 'failed':
    {
      const { message, printedText } = test.failure;
      const origin = formatFailureOrigin(test.failure, name);
      const detail = origin === '' ? message : `${origin}: ${message}`;
      const [headline = ''] = cutMessage(message).split(/[\r\n]/u, 1);

      return [
        `<failure message="${attribute(headline)}">${escapeXml(detail)}</failure>`,
        ...printedText === '' ? [] : [`<system-out>${escapeXml(printedText)}</system-out>`],
      ];
    }
  }
};

const formatCase = (name: PackageName, test: TestAnswer): string =>
{
  const className = formatClassName(name, test.target);
  const start = `    <testcase classname="${attribute(className)}" name="${attribute(test.name)}"`;
  const details = listDetails(name, test);

  return details.length === 0
    ? `${start}/>`
    : [`${start}>`, ...details.map((detail) => `      ${detail}`), '    </testcase>'].join('\n');
};

// bell times the whole run. Individual cases have no timing or reliable definition site.
export const formatTestJUnit = (report: TestResult): string =>
{
  const { counts, tests, durationMs } = report;
  const summary = `tests="${tests.length}" failures="${counts.failed}" errors="0" skipped="${counts.leftOut}" time="${
    (durationMs / 1000).toFixed(3)
  }"`;
  const name = formatPackageDisplayName(report.name);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites ${summary}>`,
    `  <testsuite name="${attribute(name)}" ${summary}>`,
    ...tests.map((test) => formatCase(report.name, test)),
    ...report.emptyRunFailed === true
      ? ['    <system-err>--fail-on-empty requires at least one test to run</system-err>']
      : [],
    '  </testsuite>',
    '</testsuites>',
    '',
  ].join('\n');
};
