export const ARCHIVE_COMPRESSED_MAX_BYTES = 50 * 1024 * 1024;
export const ARCHIVE_UNPACKED_MAX_BYTES = 250 * 1024 * 1024;
export const ARCHIVE_FILE_MAX_COUNT = 20_000;
// The longest path of an archive entry in UTF-16 code units, as a JavaScript string counts them: the pack and the
// admission refuse a longer one, and the reads of a stored version list and read none.
export const ARCHIVE_PATH_MAX_LENGTH = 4096;
// The names in the path of an archive entry, its own included. The deepest published package of December 2026 has 7, and
// the deepest file of a toolchain 11.
export const ARCHIVE_PATH_MAX_DEPTH = 64;
// The rattlebell.json of an archive. The largest published one of December 2026 has 1 kB.
export const ARCHIVE_MANIFEST_MAX_BYTES = 256 * 1024;

// Above the build archive of rattle-foundation@0.1.0-preview.3: 73 MB, unpacked 236 MB in 1885 files and folders.
export const TOOLCHAIN_ARCHIVE_COMPRESSED_MAX_BYTES = 512 * 1024 * 1024;
export const TOOLCHAIN_ARCHIVE_UNPACKED_MAX_BYTES = 2 * 1024 * 1024 * 1024;
export const TOOLCHAIN_ARCHIVE_FILE_MAX_COUNT = 50_000;

// Above the proof kit of rattle-foundation@0.1.0-preview.3: 463 MB, unpacked 3.3 GB in 11520 files and folders.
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
export const SCRIPT_NAME_MAX_LENGTH = 64;
export const TEST_FILE_NAME_MAX_LENGTH = 128;
// The longest login GitHub issues.
export const GITHUB_LOGIN_MAX_LENGTH = 39;
// A scope is a login.
export const SCOPE_MAX_LENGTH = GITHUB_LOGIN_MAX_LENGTH;

// The bounds of the package format of the Rattle Foundation for the whole name of a crate, acme__http included in
// acme__http___codec: a tool writes up to the first and reads up to the second. A package may have a longer name, and the
// cargo index then lacks its versions.
export const CRATE_NAME_MAX_LENGTH = 64;
export const CRATE_NAME_READ_MAX_LENGTH = 128;

// The programs of one package, the one of its root included. Each is proved with its package, within the one timeout of
// the check.
export const PACKAGE_PROGRAM_MAX_COUNT = 32;
// The internal crates of one published package, a bound on what one check proves. A package nobody publishes, such as the
// one of a large repository, has no such bound.
export const PACKAGE_INTERNAL_CRATE_MAX_COUNT = 32;
// One proved program a checker keeps, whose memory holds the whole file. The largest of the registry in December 2026
// has 245 kB.
export const PACKAGE_PROGRAM_MAX_BYTES = 50 * 1024 * 1024;

export const UNPUBLISH_WINDOW_HOURS = 72;
// The message of a yank or a deprecation, in UTF-16 code units, as the length of a string counts, so an emoji of the
// astral planes counts twice.
export const VERSION_NOTICE_MESSAGE_MAX_LENGTH = 300;
/** @deprecated Replaced by VERSION_NOTICE_MESSAGE_MAX_LENGTH. */
export const YANK_MESSAGE_MAX_LENGTH = VERSION_NOTICE_MESSAGE_MAX_LENGTH;
// Of one advisory, which its routes hold a filing and a change to. The lengths count UTF-16 code units.
export const ADVISORY_DETAILS_MAX_LENGTH = 10_000;
export const ADVISORY_AFFECTED_RANGE_MAX_COUNT = 20;
export const ADVISORY_ALIAS_MAX_COUNT = 20;
export const ADVISORY_ALIAS_MAX_LENGTH = 64;
export const ADVISORY_REFERENCE_MAX_COUNT = 20;
export const ADVISORY_REFERENCE_URL_MAX_LENGTH = 2048;
export const MINIMUM_RELEASE_AGE_DEFAULT_HOURS = 72;
// The latest publishedAt z.iso.datetime() accepts is 9999-12-31T23:59:59.999Z, and adding this many hours is the last
// valid millisecond a Date holds; adding one more hour overflows new Date(...).toISOString().
export const MINIMUM_RELEASE_AGE_MAX_HOURS = 2_329_610_472;
// The text of one unproved goal in checks.ts and platform-checks.ts, in UTF-16 code units. The proof system cuts a
// longer one, and `bell check` up to 0.8.0 does for the old contract.
export const PLATFORM_CHECK_GOAL_MAX_LENGTH = 4096;
// Each list of reported names in checks.ts (assumed and foreign functions, unsupported settings), and the open
// assumptions of a refused platform check. The proof system cuts to it, `bell check` up to 0.8.0 for the old contract.
export const PLATFORM_CHECK_ASSUMPTION_MAX_COUNT = 50;
// One name of those lists or the function name of a goal, in UTF-16 code units. The proof system cuts to it, and
// `bell check` up to 0.8.0 does for the old contract.
export const PLATFORM_CHECK_ASSUMPTION_NAME_MAX_LENGTH = 256;
// The goals listed of one refused package, in checks.ts and in the output of `bell check`. The proof system cuts a
// longer list, and `bell check` up to 0.8.0 does for the old contract.
export const CHECK_GOAL_MAX_COUNT = 100;
// The message of a rejected source and of a run without a verdict, in UTF-16 code units. The proof system cuts a longer
// one, and `bell check` up to 0.8.0 does for the old contract.
export const CHECK_SOURCE_MESSAGE_MAX_LENGTH = 4096;
// The result document of a platform check in UTF-8 bytes: the checker writes no larger one, and the registry reads no
// more.
export const PLATFORM_CHECK_RESULT_MAX_BYTES = 65_536;
// A contracts document as a builder hands it in, measured by getJsonByteCount. A function takes 1.1 to 1.5 kB in the
// packages of December 2026, so it holds about 3000. The builder makes no larger one and cuts none. The registry reads no
// more bytes than this, and measures the document again after its parse, which can lengthen a text it cleans.
export const BUILT_CONTRACTS_DOCUMENT_MAX_BYTES = 4 * 1024 * 1024;
// The whole answer of getContractsDocument, state included, measured by getJsonByteCount; a reader reads no more. Above
// the bound of the built document by the room for every claim of every function, so the registry leaves out no finding:
// where a counterexample would pass this bound, it writes null in its place.
export const CONTRACTS_DOCUMENT_MAX_BYTES = 16 * 1024 * 1024;
// The document of an artifact entry in UTF-8 bytes. An artifact takes about 350 of them and a package below about 200, so
// it holds 264 artifacts, the 8 kinds of 33 crates, and 4000 packages.
export const ARTIFACT_ENTRY_MAX_BYTES = 1024 * 1024;
// Every artifact a document lists, the ones of a kind the reader does not know included. The 264 above leave room for
// kinds to come.
export const ARTIFACT_ENTRY_ARTIFACT_MAX_COUNT = 512;
// The main crate and the internal ones, since the check of a published package refuses more.
export const ARTIFACT_ENTRY_CRATE_MAX_COUNT = PACKAGE_INTERNAL_CRATE_MAX_COUNT + 1;
// The dependencies of one crate: the ones of the manifest and the internal crates beside it.
export const ARTIFACT_ENTRY_CRATE_DEPENDENCY_MAX_COUNT = MANIFEST_DEPENDENCY_MAX_COUNT
  + PACKAGE_INTERNAL_CRATE_MAX_COUNT;
// Every package below the version, the count ARTIFACT_ENTRY_MAX_BYTES has room for.
export const ARTIFACT_ENTRY_PACKAGE_BELOW_MAX_COUNT = 4000;
// All artifacts of one entry together, plain and packed; a single one has no bound of its own. The largest package
// measured in December 2026 has 983 MB, packed 99 MB, and the files grow with the packages below, so both bounds leave
// room for many times that.
export const ARTIFACT_ENTRY_PLAIN_MAX_BYTES = 16 * 1024 * 1024 * 1024;
export const ARTIFACT_ENTRY_PACKED_MAX_BYTES = 2 * 1024 * 1024 * 1024;
// The assignment of one check in UTF-8 bytes. A signed address takes up to 2 kB, and an entry of one crate has seven, of its
// document and of the six kinds requiredArtifactKinds lists for a proof, so it holds about 2000 entries. Whoever writes one
// hands fewer entries before it passes the bound.
export const CHECK_ASSIGNMENT_MAX_BYTES = 32 * 1024 * 1024;
// The functions the answer of getVersionCapabilities names per capability, beside the number of all: a binding to a C
// library can hold thousands of foreign ones. No schema enforces the bound, since a released client would refuse the whole
// answer once it rises.
export const VERSION_CAPABILITY_FUNCTION_MAX_COUNT = 50;
// The combinations the registry lists per version and toolchain, the ones accepted last. A document of 20 versions with
// 10 packages below each then takes 92 kB, 2.8 kB as gzip, against 16 kB and 1.7 kB without them. No schema enforces
// the bound, since a released bell would refuse the whole document once it rises.
export const ACCEPTED_COMBINATION_MAX_COUNT = 16;

export const SESSION_TOKEN_LIFETIME_DAYS = 30;
export const CLI_TOKEN_LIFETIME_DAYS = 30;
export const CI_TOKEN_MAX_LIFETIME_DAYS = 365;
export const OIDC_TOKEN_LIFETIME_MINUTES = 15;
// An OIDC token of GitHub Actions is about 1.5 KB; the bound caps the work of the public exchange route.
export const OIDC_TOKEN_MAX_LENGTH = 16_384;

// Of one scope. No schema enforces a count, since a released reader would refuse a whole list once it rises. The registry
// refuses a version over the daily count with rate-limited, and anything over one of the other counts with invalid-request.
export const PRIVATE_PACKAGE_MAX_COUNT = 50;
export const PRIVATE_VERSION_DAILY_MAX_COUNT = 30;
export const SCOPE_READER_MAX_COUNT = 50;
export const READ_TOKEN_MAX_COUNT = 20;
export const READ_TOKEN_MIN_LIFETIME_DAYS = 1;
export const READ_TOKEN_MAX_LIFETIME_DAYS = 365;

export const DEVICE_CODE_LIFETIME_SECONDS = 900;
export const DEVICE_CODE_POLL_INTERVAL_SECONDS = 5;
export const UPLOAD_URL_LIFETIME_SECONDS = 900;

// How long the organizations GitHub named at the last check of an account stand. A route that needs a check no older than
// this says so and refuses with organization-check-due.
export const ORGANIZATION_CHECK_LIFETIME_HOURS = 24;
// The packages of one addTrustedPublisherToPackages and the scopes of one addOrganizations.
export const ACCOUNT_BATCH_MAX_COUNT = 100;

// The weekly number counts the current UTC day and the days before it, this many in all.
export const DOWNLOADS_WEEKLY_WINDOW_DAYS = 7;
// 52 weeks of UTC days, the current day last.
export const DOWNLOADS_HISTORY_DAYS = 364;
// The logs of the CDN, from which the downloads are counted, are deleted after this many days.
export const CDN_LOG_RETENTION_DAYS = 30;

// The packages in each list of getTrendingPackageList and of the old getTrendingPackages. No schema enforces the bound,
// since a released client would refuse the whole answer once it rises.
export const TRENDING_PACKAGE_MAX_COUNT = 50;
// The entries in each list of getLatestChecks and of the old getLatestPlatformChecks, bound by no schema either, for
// the same reason.
export const LATEST_PLATFORM_CHECK_MAX_COUNT = 20;

// The longest display name of a package, @scope/name.
export const PACKAGE_SEARCH_TEXT_MAX_LENGTH = SCOPE_MAX_LENGTH + PACKAGE_LOCAL_NAME_MAX_LENGTH + 2;
export const PACKAGE_SEARCH_WORD_MAX_COUNT = 8;
// The packages in one answer of findPackages and the similar ones beside them, bound by no schema either.
export const PACKAGE_SEARCH_PAGE_SIZE = 20;
export const SIMILAR_PACKAGE_MAX_COUNT = 5;
// Where the last page of a search starts, so no request makes the registry rank and skip more.
export const PACKAGE_SEARCH_OFFSET_MAX = 200;
// The packages in one answer of rankPackages, bound by no schema either.
export const PACKAGE_RANKING_PAGE_SIZE = 50;
// Where the last page of a ranking starts, so no request makes the registry skip more.
export const PACKAGE_RANKING_OFFSET_MAX = 10_000;

export const FUNCTION_SEARCH_TEXT_MAX_LENGTH = 200;
export const FUNCTION_SEARCH_WORD_MAX_COUNT = 8;
export const FUNCTION_TYPE_TEXT_MAX_LENGTH = 100;
// The functions in one answer of findFunctions and the clauses of each, bound by no schema either.
export const FUNCTION_SEARCH_PAGE_SIZE = 20;
export const FOUND_CLAUSE_MAX_COUNT = 3;
// Where the last page of a search starts, so no request makes the registry rank and skip more.
export const FUNCTION_SEARCH_OFFSET_MAX = 200;
// Every match the pages of one search offer. The last page names no next one, also where more functions match.
export const FUNCTION_SEARCH_MATCH_MAX_COUNT = FUNCTION_SEARCH_OFFSET_MAX + FUNCTION_SEARCH_PAGE_SIZE;
