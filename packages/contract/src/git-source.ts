import { z } from 'zod';

// What a manifest or a lockfile names of a git repository. Each value reaches the command line of git, and an ssh URL
// that of ssh, so each schema says what is allowed, and none allows a text that either could take for an option.

// The full id of an object of a git repository, by SHA-1 or by SHA-256.
export const gitObjectIdSchema = z.string()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u, 'not a full object id of git')
  .brand<'GitObjectId'>();

export type GitObjectId = z.infer<typeof gitObjectIdSchema>;

// A name, or an IPv6 address in brackets.
const HOST_PATTERN = '(?:[A-Za-z0-9][A-Za-z0-9.-]*|\\[[0-9A-Fa-f:.]+\\])(?::[0-9]{1,5})?';

// The characters RFC 3986 allows unescaped. git decodes a percent sign, which would hide any other character behind it.
const PATH_PATTERN = "/[A-Za-z0-9._~!$&'()*+,;=:@/-]+";

// Over https without any user, since a token fits there too, and both files are committed. Over ssh the user is part of
// the address. No other transport: `ext::` runs a command, and http and git prove no host.
export const gitRepositoryUrlSchema = z.string()
  .regex(
    new RegExp(`^(?:https://|ssh://(?:[A-Za-z0-9][A-Za-z0-9._-]*@)?)${HOST_PATTERN}${PATH_PATTERN}$`, 'u'),
    'not the URL of a git repository, which starts with https:// or ssh:// and holds no password, no query, and over https no user',
  )
  .brand<'GitRepositoryUrl'>();

export type GitRepositoryUrl = z.infer<typeof gitRepositoryUrlSchema>;

// A branch or a tag by its short name, as `git check-ref-format --branch` takes it.
export const gitRefNameSchema = z.string()
  .regex(
    /^(?![-./])(?!@$)(?![^\\]*(?:\.\.|\/\/|\/\.|@\{|\.lock(?:\/|$)))[^\u0000- \u007F~^:?*[\\]*[^\u0000- \u007F~^:?*[\\/.]$/u,
    'not a name git takes for a branch or a tag',
  )
  .brand<'GitRefName'>();

export type GitRefName = z.infer<typeof gitRefNameSchema>;
