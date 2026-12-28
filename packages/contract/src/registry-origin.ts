// A token travels in clear over http, so http stands only for a registry on this machine.
const LOOPBACK_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];

// null for a text that is no https URL, nor an http one of this machine.
export const findRegistryOrigin = (text: string): string | null =>
{
  const url = URL.parse(text);
  const secure = url !== null
    && (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTNAMES.includes(url.hostname)));

  return secure ? url.origin : null;
};
