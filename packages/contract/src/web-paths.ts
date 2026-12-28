import type { PackageName } from './names.ts';
import type { Version } from './versions.ts';

// A refused login redirects to this path, with the error parameter holding a BellError code.
export const WEB_LOGIN_PATH = '/login';

export const WEB_ACCOUNT_PATH = '/account';

// The page of the organizations of an account, which leads to GitHub for a check of them.
export const WEB_ORGANIZATIONS_PATH = '/account/organizations';

// The page a check started by startOrganizationClaim returns to; the website leads it on to WEB_ORGANIZATIONS_PATH.
/** @deprecated Replaced by WEB_ORGANIZATIONS_PATH. */
export const WEB_CLAIM_PATH = '/account/claim';

// The verification URL of a device login is the public origin, this path, and the user code parameter.
export const WEB_DEVICE_PATH = '/device';

// The website is to serve the file schema/rattlebell.json of this package here, the JSON Schema of rattlebell.json. Until
// it does, docs/manifest.md points editors at the file on GitHub.
export const WEB_MANIFEST_SCHEMA_PATH = '/schema/rattlebell.json';

export const WEB_ERROR_QUERY_PARAMETER = 'error';

export const WEB_USER_CODE_QUERY_PARAMETER = 'code';

// The path of the website to go back to after a flow.
export const WEB_RETURN_TO_QUERY_PARAMETER = 'returnTo';

// Each segment of an archive path is encoded on its own, so a segment holding a character such as % or ? stays one
// segment of the URL, and the page decodes it back to the same text.
const encodeArchivePath = (path: string): string =>
{
  return path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
};

export const buildWebDevicePath = (userCode: string): string =>
{
  const query = new URLSearchParams({ [WEB_USER_CODE_QUERY_PARAMETER]: userCode });

  return `${WEB_DEVICE_PATH}?${query.toString()}`;
};

export const buildWebPackagePath = (name: PackageName): string =>
{
  return `/packages/${encodeURIComponent(name)}`;
};

const buildWebVersionPath = (name: PackageName, version: Version): string =>
{
  return `${buildWebPackagePath(name)}/versions/${encodeURIComponent(version)}`;
};

// The folder of a version by its path in the archive; the empty path is the root.
export const buildWebVersionFolderPath = (params: {
  name: PackageName;
  version: Version;
  folderPath: string;
}): string =>
{
  const rootPath = `${buildWebVersionPath(params.name, params.version)}/files`;

  if (params.folderPath === '')
  {
    return rootPath;
  }

  return `${rootPath}/${encodeArchivePath(params.folderPath)}`;
};

export const buildWebVersionFilePath = (params: {
  name: PackageName;
  version: Version;
  path: string;
}): string =>
{
  return `${buildWebVersionPath(params.name, params.version)}/file/${encodeArchivePath(params.path)}`;
};
