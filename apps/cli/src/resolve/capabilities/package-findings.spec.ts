import { describe, expect, it } from 'vitest';

import { buildSpecReading, buildSpecReadings, specUnreadError } from '../../testing/capability-readings.ts';
import { toSpecName } from '../../testing/dependency-commands.ts';
import { getPackageFindings, listPackageFindings, listUnreadPackages } from './package-findings.ts';

const readings = buildSpecReadings({
  http: buildSpecReading('http'),
  json: buildSpecReading('json'),
  sqlite: specUnreadError,
});

describe('listPackageFindings', () =>
{
  it('trusts the marks of a proved package alone, and knows nothing of an unread one, proved or not', () =>
  {
    const findings = listPackageFindings(readings, new Set([toSpecName('http'), toSpecName('sqlite')]));

    expect([...findings].map(([name, own]) => [name, own.map((finding) => finding.state)])).toEqual([
      ['http', ['absent', 'absent', 'absent']],
      ['json', ['unknown', 'unknown', 'absent']],
      ['sqlite', ['unknown', 'unknown', 'unknown']],
    ]);
  });

  it('answers nothing for a package nobody asked for', () =>
  {
    expect(() => getPackageFindings(listPackageFindings(readings, new Set()), toSpecName('yaml'))).toThrow('yaml');
  });
});

describe('listUnreadPackages', () =>
{
  it('names the unread ones among the names, in their order', () =>
  {
    const names = ['sqlite', 'http', 'yaml'].map(toSpecName);

    expect(listUnreadPackages(readings, names)).toEqual([{ name: 'sqlite', error: specUnreadError }]);
    expect(listUnreadPackages(readings, [toSpecName('http')])).toEqual([]);
  });
});
