import { describe, expect, it } from 'vitest';

import { getLintExitStatus, getLintGroupName, lintCommandJsonDocumentSchema } from './lint-command.ts';

const place = { path: 'crates/codec/src/lib.rt', line: 12, column: 8 };
const warning = {
  name: 'a_lint_in_a_newer_compiler',
  subject: 'code',
  level: 'warning',
  message: 'unused value',
  suggestion: null,
  place: place,
};
const contract = { ...warning, subject: 'contract', suggestion: 'say what the function returns' };
const denied = { ...warning, name: 'unused_variables', level: 'error', place: null };
const project = { projectName: 'acme__app', projectFolder: '/work/my app' };

describe('lintCommandJsonDocumentSchema', () =>
{
  it.each([
    { title: 'no lints', result: { ...project, lints: [] }, groups: [], status: 0 },
    { title: 'a new code lint', result: { ...project, lints: [warning] }, groups: ['code'], status: 3 },
    {
      title: 'code warnings allowed',
      result: { ...project, lints: [warning], allowCodeWarnings: true },
      groups: ['code'],
      status: 0,
    },
    { title: 'a contract warning', result: { ...project, lints: [contract] }, groups: ['contract'], status: 2 },
    {
      title: 'a denied lint without a place',
      result: { ...project, lints: [denied, warning], allowCodeWarnings: true },
      groups: ['denied', 'code'],
      status: 2,
    },
    {
      title: 'a mix of both kinds of warning',
      result: { ...project, lints: [contract, warning], allowCodeWarnings: true },
      groups: ['contract', 'code'],
      status: 2,
    },
  ])('keeps the findings and exit status for $title', ({ result, groups, status }) =>
  {
    const document = { ok: true, result: result, asOf: '2026-03-16T12:01:00.000Z' };
    const parsed = lintCommandJsonDocumentSchema.parse(document);

    expect(parsed).toEqual(document);
    if (!parsed.ok)
    {
      throw new Error(parsed.error.message);
    }

    expect(parsed.result.lints.map(getLintGroupName)).toEqual(groups);
    expect(getLintExitStatus(parsed.result)).toBe(status);
  });

  it('keeps an error of the command separate from lints', () =>
  {
    const error = { code: 'build-failed', message: 'The compiler rejected the sources.', fix: 'Run bell build.' };
    expect(lintCommandJsonDocumentSchema.parse({ ok: false, error: error })).toEqual({ ok: false, error: error });
  });

  it.each([
    { label: 'a project without its folder', result: { projectName: project.projectName, lints: [] } },
    { label: 'an unknown level', result: { ...project, lints: [{ ...warning, level: 'low' }] } },
    { label: 'an unknown subject', result: { ...project, lints: [{ ...warning, subject: 'type' }] } },
    { label: 'a missing name', result: { ...project, lints: [{ ...warning, name: '' }] } },
    { label: 'a partial place', result: { ...project, lints: [{ ...warning, place: { path: 'src/lib.rt' } }] } },
    { label: 'a zero column', result: { ...project, lints: [{ ...warning, place: { ...place, column: 0 } }] } },
    { label: 'an unreadable option', result: { ...project, lints: [], allowCodeWarnings: 'yes' } },
  ])('refuses $label', ({ result }) =>
  {
    expect(lintCommandJsonDocumentSchema.safeParse({ ok: true, result: result }).success).toBe(false);
  });
});
