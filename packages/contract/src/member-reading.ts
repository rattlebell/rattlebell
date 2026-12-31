import type { BellResult } from './errors.ts';
import type { PackageVisibility } from './routes/publish.ts';

export type MembersFirstAnswer<T> = {
  // Where the package lives; null where no answer settles it.
  visibility: PackageVisibility | null;
  result: BellResult<T>;
};

// Only not-found of the members moves on to what everybody reads, so a public package never stands in for a private one
// the registry did not answer for.
export const loadMembersFirst = async <T>(params: {
  loadForMembers: () => Promise<BellResult<T>>;
  loadForEverybody: () => Promise<BellResult<T>>;
  // A name of the scope that another scope owns is not the package the caller asks for.
  isOfScope: (value: T) => boolean;
}): Promise<MembersFirstAnswer<T>> =>
{
  const forMembers = await params.loadForMembers();

  if (forMembers.success)
  {
    return { visibility: 'private', result: forMembers };
  }

  if (forMembers.error.code !== 'not-found')
  {
    return { visibility: null, result: forMembers };
  }

  const forEverybody = await params.loadForEverybody();

  if (!forEverybody.success)
  {
    return { visibility: null, result: forEverybody };
  }

  return params.isOfScope(forEverybody.value)
    ? { visibility: 'public', result: forEverybody }
    : { visibility: null, result: forMembers };
};

// The storage refuses a signed URL that ran out, so a refused download gets one more. Where the storage gave no answer,
// another URL would change nothing.
export const downloadSignedFile = async (params: {
  loadAddress: () => Promise<BellResult<string>>;
  // Answers registry-unreachable where the storage gave no answer.
  download: (signedUrl: string) => Promise<BellResult<Response>>;
}): Promise<BellResult<Response>> =>
{
  const downloadOnce = async (address: BellResult<string>): Promise<BellResult<Response>> =>
  {
    return address.success ? params.download(address.value) : address;
  };
  const firstAddress = await params.loadAddress();
  const firstDownload = await downloadOnce(firstAddress);

  if (!firstAddress.success || firstDownload.success || firstDownload.error.code === 'registry-unreachable')
  {
    return firstDownload;
  }

  return downloadOnce(await params.loadAddress());
};
