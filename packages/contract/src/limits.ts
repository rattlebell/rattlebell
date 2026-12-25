export const ARCHIVE_COMPRESSED_MAX_BYTES = 50 * 1024 * 1024;
export const ARCHIVE_UNPACKED_MAX_BYTES = 250 * 1024 * 1024;
export const ARCHIVE_FILE_MAX_COUNT = 20_000;
// The longest path of an archive entry in UTF-16 code units, as a JavaScript string counts them: the pack and the
// admission refuse a longer one, and the reads of a stored version list and read none.
export const ARCHIVE_PATH_MAX_LENGTH = 4096;

// Provisional until the first real build of a toolchain is measured: the folder library of the Rattle repository holds
// 3473 files in about 35 MiB, and the size of the compiler is not known yet.
export const TOOLCHAIN_ARCHIVE_COMPRESSED_MAX_BYTES = 512 * 1024 * 1024;
export const TOOLCHAIN_ARCHIVE_UNPACKED_MAX_BYTES = 2 * 1024 * 1024 * 1024;
export const TOOLCHAIN_ARCHIVE_FILE_MAX_COUNT = 50_000;

// Provisional until the first proof kit is built: its records were 30 files of 3.0 GB together, and a shallow checkout
// of the Rattle repository 1.1 GB; how well the records compress is not measured.
export const PROOF_KIT_ARCHIVE_COMPRESSED_MAX_BYTES = 8 * 1024 * 1024 * 1024;
export const PROOF_KIT_ARCHIVE_UNPACKED_MAX_BYTES = 16 * 1024 * 1024 * 1024;
export const PROOF_KIT_ARCHIVE_FILE_MAX_COUNT = 100_000;

// The publish or the unpublish of a version is one DynamoDB transaction of at most 100 items: the version, its package,
// one item per dependency, and the keyword items of its package, a delete per keyword it loses and a put per keyword it
// gains. So 2 + 64 + 2 × 16 = 98.
export const MANIFEST_DEPENDENCY_MAX_COUNT = 64;
export const PACKAGE_INDEXED_KEYWORD_MAX_COUNT = 16;

// The longest topic GitHub takes.
export const KEYWORD_MAX_LENGTH = 50;
export const MANIFEST_DESCRIPTION_MAX_LENGTH = 300;

export const PACKAGE_LOCAL_NAME_MAX_LENGTH = 64;
// The longest login GitHub issues.
export const GITHUB_LOGIN_MAX_LENGTH = 39;
// A scope is a login.
export const SCOPE_MAX_LENGTH = GITHUB_LOGIN_MAX_LENGTH;

export const UNPUBLISH_WINDOW_HOURS = 72;
// In UTF-16 code units, as the length of a string counts, so an emoji of the astral planes counts twice.
export const YANK_MESSAGE_MAX_LENGTH = 300;
export const MINIMUM_RELEASE_AGE_DEFAULT_HOURS = 72;
// The latest publishedAt z.iso.datetime() accepts is 9999-12-31T23:59:59.999Z, and adding this many hours is the last
// valid millisecond a Date holds; adding one more hour overflows new Date(...).toISOString().
export const MINIMUM_RELEASE_AGE_MAX_HOURS = 2_329_610_472;
// The goal of a refused platform check as Rattle prints it, in UTF-16 code units; the registry cuts a longer one.
export const PLATFORM_CHECK_GOAL_MAX_LENGTH = 4096;
// The open assumptions a refused platform check names, and the length of one name in UTF-16 code units; `bell check`
// cuts a longer list and a longer name.
export const PLATFORM_CHECK_ASSUMPTION_MAX_COUNT = 50;
export const PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH = 256;
// The goals `bell check` names of one refused package; it cuts a longer list.
export const CHECK_GOAL_MAX_COUNT = 100;
// The message of a rejected source as Rattle prints it, in UTF-16 code units; `bell check` cuts a longer one.
export const CHECK_SOURCE_MESSAGE_MAX_LENGTH = 4096;
// The result document of a platform check in UTF-8 bytes: the checker writes no larger one, and the registry reads no
// more.
export const PLATFORM_CHECK_RESULT_MAX_BYTES = 65_536;
// The combinations the registry lists per version and toolchain, the ones accepted last. A document of 20 versions with
// 10 packages below each then takes 92 kB, 2.8 kB as gzip, against 16 kB and 1.7 kB without them. No schema enforces
// the bound, since a released bell would refuse the whole document once it rises.
export const ACCEPTED_COMBINATION_MAX_COUNT = 16;
// How long `bell check` waits after its timeout for Bazel to cancel its actions and close its files on SIGINT before it
// kills Bazel; the platform checker counts it into the time a check takes.
export const CHECK_BAZEL_STOP_GRACE_SECONDS = 10;

export const SESSION_TOKEN_LIFETIME_DAYS = 30;
export const CLI_TOKEN_LIFETIME_DAYS = 30;
export const CI_TOKEN_MAX_LIFETIME_DAYS = 365;
export const OIDC_TOKEN_LIFETIME_MINUTES = 15;
// An OIDC token of GitHub Actions is about 1.5 KB; the bound caps the work of the public exchange route.
export const OIDC_TOKEN_MAX_LENGTH = 16_384;

export const DEVICE_CODE_LIFETIME_SECONDS = 900;
export const DEVICE_CODE_POLL_INTERVAL_SECONDS = 5;
export const UPLOAD_URL_LIFETIME_SECONDS = 900;

// The weekly number counts the current UTC day and the days before it, this many in all.
export const DOWNLOADS_WEEKLY_WINDOW_DAYS = 7;
// 52 weeks of UTC days, the current day last.
export const DOWNLOADS_HISTORY_DAYS = 364;
// The logs of the CDN, from which the downloads are counted, are deleted after this many days.
export const CDN_LOG_RETENTION_DAYS = 30;

// The packages in each list of getTrendingPackages. No schema enforces the bound, since a released client would refuse
// the whole answer once it rises.
export const TRENDING_PACKAGE_MAX_COUNT = 50;
// The entries in each list of getLatestPlatformChecks, bound by no schema either, for the same reason.
export const LATEST_PLATFORM_CHECK_MAX_COUNT = 20;
