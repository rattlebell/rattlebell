// The path as an annotation of GitHub Actions names it. On Windows the colon after the drive is escaped too.
export const escapeAnnotationPath = (filePath: string): string =>
{
  return filePath.replaceAll('%', '%25').replaceAll(':', '%3A').replaceAll(',', '%2C');
};
