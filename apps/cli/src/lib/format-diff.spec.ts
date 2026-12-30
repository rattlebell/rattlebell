import { describe, expect, it } from 'vitest';

import { formatSourceDiff } from './format-diff.ts';

const preview = (before: string, after: string, path = 'src/lib.rt'): string =>
{
  return formatSourceDiff({ path: path, content: Buffer.from(before), formattedContent: Buffer.from(after) });
};

const header = '--- a/src/lib.rt\n+++ b/src/lib.rt\n';

describe('formatSourceDiff', () =>
{
  it('says nothing where even the line endings are the same', () =>
  {
    expect(preview('', '')).toBe('');
    expect(preview('a\r\nb', 'a\r\nb')).toBe('');
  });

  it('keeps three lines of context and counts lines on each side of an insertion or deletion', () =>
  {
    const prefix = 'a\nb\nc\nd\n';
    const middle = '1\n2\n3\n4\n5\n6\n7\n';
    const suffix = 'e\nf\ng\nh\n';
    expect(preview(prefix + middle + 'old\n' + suffix, prefix + 'new\nextra\n' + middle + suffix)).toBe(
      header
        + '@@ -2,6 +2,8 @@\n b\n c\n d\n+new\n+extra\n 1\n 2\n 3\n'
        + '@@ -9,7 +11,6 @@\n 5\n 6\n 7\n-old\n e\n f\n g\n',
    );
  });

  it('joins changes whose context touches', () =>
  {
    const middle = '1\n2\n3\n4\n5\n6\n';
    expect(preview('old\n' + middle + 'last\n', 'new\n' + middle + 'end\n')).toBe(
      header + '@@ -1,8 +1,8 @@\n-old\n+new\n 1\n 2\n 3\n 4\n 5\n 6\n-last\n+end\n',
    );
  });

  it('shows an empty side at line zero and tracks a missing final newline on either side', () =>
  {
    expect(preview('', 'a\n')).toBe(header + '@@ -0,0 +1 @@\n+a\n');
    expect(preview('a\n', '')).toBe(header + '@@ -1 +0,0 @@\n-a\n');
    expect(preview('a', 'a\n')).toBe(header + '@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n');
    expect(preview('a\n', 'a')).toBe(header + '@@ -1 +1 @@\n-a\n+a\n\\ No newline at end of file\n');
  });

  it('preserves a byte order mark, CRLF, tabs and an unchanged final line without a newline', () =>
  {
    expect(preview('\uFEFFα\r\n\tβ\r\nγ', '\uFEFFα\r\n  β\r\nγ')).toBe(
      header + '@@ -1,3 +1,3 @@\n \uFEFFα\r\n-\tβ\r\n+  β\r\n γ\n\\ No newline at end of file\n',
    );
  });

  it('quotes a path that would put another line in a header', () =>
  {
    const output = preview('a\n', 'b\n', 'src/a b\n"c".rt');
    expect(output).toContain('--- "a/src/a b\\n\\"c\\".rt"\n+++ "b/src/a b\\n\\"c\\".rt"\n');
  });

  it('keeps distant changes apart when a large middle moves down a line', () =>
  {
    const middle = Array.from({ length: 20000 }, (_, i) => `line ${i}\n`).join('');
    expect(preview('old\n' + middle + 'tail\n', 'new\nmore\n' + middle + 'end\n')).toBe(
      header
        + '@@ -1,4 +1,5 @@\n-old\n+new\n+more\n line 0\n line 1\n line 2\n'
        + '@@ -19999,4 +20000,4 @@\n line 19997\n line 19998\n line 19999\n-tail\n+end\n',
    );
  });

  it('keeps the context of a change that spans a comparison window', () =>
  {
    const same = 'keep\n'.repeat(255);
    const old = 'old\n'.repeat(600);
    const fresh = 'new\n'.repeat(900);
    expect(preview(same + old + same, same + fresh + same)).toBe(
      header + '@@ -253,606 +253,906 @@\n'
        + ' keep\n'.repeat(3) + '-old\n'.repeat(600) + '+new\n'.repeat(900) + ' keep\n'.repeat(3),
    );
  });

  it('bounds the comparison of very different files and keeps the whole replacement', () =>
  {
    const old = 'old\n'.repeat(10000);
    const fresh = 'new\n'.repeat(10000);
    expect(preview(old, fresh)).toBe(
      header + '@@ -1,10000 +1,10000 @@\n' + '-old\n'.repeat(10000) + '+new\n'.repeat(10000),
    );
  });
});
