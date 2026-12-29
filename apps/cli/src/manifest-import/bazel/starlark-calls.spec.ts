import { describe, expect, it } from 'vitest';

import { readStarlarkCalls } from './starlark-calls.ts';

const readArguments = (text: string): unknown =>
{
  const [call] = readStarlarkCalls(text).calls;

  return { named: call?.namedValues, positional: call?.positionalValues, unread: call?.unreadArguments };
};

describe('readStarlarkCalls', () =>
{
  it('reads the plain literals of a call', () =>
  {
    const text = `# A comment with a (
rattle_library(
    name = "bits",  # and one behind a value
    crate_edition = '2024',
    threads = 4,
    offset = -1,
    proved = False,
    deps = [
        "@rattle//library/std",
        ":words",
    ],
    tags = [],
)
`;

    expect(readStarlarkCalls(text)).toEqual({
      calls: [{
        name: 'rattle_library',
        line: 2,
        positionalValues: [],
        namedValues: {
          name: 'bits',
          crate_edition: '2024',
          threads: 4,
          offset: -1,
          proved: false,
          deps: ['@rattle//library/std', ':words'],
          tags: [],
        },
        unreadArguments: [],
      }],
      unreadLines: [],
    });
  });

  it('leaves a value that only Bazel evaluates unread as a whole, with its line', () =>
  {
    const text = `rattle_library(
    name = "bits",
    srcs = glob(["src/**"]),
    deps = [":words"] + select({
        "//conditions:default": [],
    }),
    root = ROOT,
    env = {"A": "b"},
    title = "a" + "b",
    *extra,
    **others
)`;

    expect(readArguments(text)).toEqual({
      named: { name: 'bits' },
      positional: [],
      unread: [
        { key: 'srcs', line: 3 },
        { key: 'deps', line: 4 },
        { key: 'root', line: 7 },
        { key: 'env', line: 8 },
        { key: 'title', line: 9 },
        { key: null, line: 10 },
        { key: null, line: 11 },
      ],
    });
  });

  it('reads every form of a string, and none with an escape it does not decode', () =>
  {
    expect(readArguments(String.raw`f("a\"b", 'c\\', r"d\n", """e
"f" """, "\x41", b"g")`)).toEqual({
      named: {},
      positional: ['a"b', 'c\\', String.raw`d\n`, 'e\n"f" '],
      unread: [{ key: null, line: 2 }, { key: null, line: 2 }],
    });
  });

  it('answers the line of each statement that is no call, and none of a text alone', () =>
  {
    const text = `"""A module."""

rust = use_extension("@rules_rust//rust:extensions.bzl", "rust")
rust.toolchain(edition = "2024")
VERSION = "1.0.0"
[rattle_test(name = name) for name in NAMES]
f("a") + f("b")
def build():
    rattle_library(name = "hidden")

f("c"); f("d")
`;
    const { calls, unreadLines } = readStarlarkCalls(text);

    expect(calls.map((call) => [call.name, call.line])).toEqual([['rust.toolchain', 4], ['f', 11], ['f', 11]]);
    expect(unreadLines).toEqual([3, 5, 6, 7, 8]);
  });

  it.each([
    ['a call without its end', 'f(name = "a")\n\ng(\n    name = "b"\n'],
    ['a string without its end', 'f(name = "a")\n\ng(name = "b\n)'],
    ['a text without its end', 'f(name = "a")\n\n"""g(name = "b")'],
  ])('keeps the calls before %s', (_case, text) =>
  {
    const { calls, unreadLines } = readStarlarkCalls(text);
    const argumentLines = calls.flatMap((call) => call.unreadArguments.map((unread) => unread.line));

    expect(calls[0]?.namedValues).toEqual({ name: 'a' });
    expect([...unreadLines, ...argumentLines]).toEqual([3]);
  });

  it('takes a name of an object as any other', () =>
  {
    const [call] = readStarlarkCalls('f(__proto__ = "a", constructor = "b")').calls;

    expect(Object.entries(call?.namedValues ?? {})).toEqual([['__proto__', 'a'], ['constructor', 'b']]);
  });

  it.each([
    ['open brackets', '('.repeat(1_000_000)],
    ['nested lists', `f(a = ${'['.repeat(500_000)}${']'.repeat(500_000)})`],
    ['quotes', `f(${'"""\\'.repeat(200_000)}`],
    ['backslashes', '\\'.repeat(1_000_000)],
  ])('ends on one megabyte of %s', (_case, text) =>
  {
    expect(readStarlarkCalls(text).calls.flatMap((call) => Object.keys(call.namedValues))).toEqual([]);
  });
});
