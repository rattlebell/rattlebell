import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type NameRule = {
  pattern: RegExp;
  message: string;
};

type NameException = {
  path: string;
  allowedText: RegExp;
  reason: string;
};

const ROOT_FOLDER = join(import.meta.dirname, '..');

const NAME_RULES: NameRule[] = [
  {
    pattern: /rattlebel(?!l)/i,
    message: 'the name is spelled rattlebell, with two l',
  },
  {
    pattern: /(?<![A-Za-z0-9_])Rattlebell(?![A-Za-z0-9_])/,
    message: 'the name stands in lowercase in prose: rattlebell',
  },
];

const NAME_EXCEPTIONS: NameException[] = [
  {
    path: 'resources/homebrew/rattlebell.rb',
    allowedText: /class Rattlebell < Formula/g,
    reason: 'Ruby demands a constant with a capital letter',
  },
  {
    path: 'scripts/check-name.ts',
    allowedText: /.+/g,
    reason: 'the guard states the spelling it looks for',
  },
];

const listTrackedPaths = (): string[] =>
{
  const output = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT_FOLDER, encoding: 'utf8' });

  return output.split('\0').filter((path) => path.length > 0);
};

const exceptionsFor = (path: string): NameException[] =>
{
  return NAME_EXCEPTIONS.filter((exception) => exception.path === path);
};

const brokenRulesOf = (text: string, path: string): NameRule[] =>
{
  const remainingText = exceptionsFor(path).reduce(
    (remaining, exception) => remaining.replace(exception.allowedText, ''),
    text,
  );

  return NAME_RULES.filter((rule) => rule.pattern.test(remainingText));
};

const checkPathName = (path: string): string[] =>
{
  return brokenRulesOf(path, path).map((rule) => `${path}: file name, ${rule.message}`);
};

const checkContent = (path: string, content: Buffer): string[] =>
{
  if (content.includes(0))
  {
    return [];
  }

  return content
    .toString('utf8')
    .split('\n')
    .flatMap((line, index) => brokenRulesOf(line, path).map((rule) => `${path}:${index + 1}: ${rule.message}`));
};

const checkTrackedPath = (path: string): string[] =>
{
  const content = readFileSync(join(ROOT_FOLDER, path));

  return [...checkPathName(path), ...checkContent(path, content)];
};

const main = (): void =>
{
  const paths = listTrackedPaths();
  const hits = paths.flatMap(checkTrackedPath);

  if (hits.length > 0)
  {
    for (const hit of hits)
    {
      console.log(hit);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`name check passed for ${paths.length} tracked paths`);
};

main();
