declare module 'postject'
{
  export const inject: (
    filename: string,
    resourceName: string,
    resourceData: Buffer,
    options: { sentinelFuse: string; machoSegmentName: string; },
  ) => Promise<void>;
}
