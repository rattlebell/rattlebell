// Whether the folder is the outer one or stands in it.
export const isFolderWithin = (params: {
  folderPath: string;
  outerPath: string;
  // Of the paths of the system, such as a backslash on Windows.
  separator: string;
}): boolean =>
{
  // The root of a drive ends in the separator already.
  const outerStart = params.outerPath.endsWith(params.separator)
    ? params.outerPath
    : `${params.outerPath}${params.separator}`;

  return params.folderPath === params.outerPath || params.folderPath.startsWith(outerStart);
};
