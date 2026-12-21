export type PasswdEntry = {
  uid: number;
  gid: number;
  home: string;
};

const PASSWD_FIELD_COUNT = 7;
const ID_PATTERN = /^\d+$/u;

// A line of /etc/passwd is name:password:uid:gid:gecos:home:shell; null when no well-formed line names the user.
export const findPasswdEntry = (passwdText: string, userName: string): PasswdEntry | null =>
{
  for (const line of passwdText.split('\n'))
  {
    const fields = line.split(':');

    if (fields.length !== PASSWD_FIELD_COUNT || fields[0] !== userName)
    {
      continue;
    }

    const [, , uidText = '', gidText = '', , home = ''] = fields;

    if (!ID_PATTERN.test(uidText) || !ID_PATTERN.test(gidText) || !home.startsWith('/'))
    {
      return null;
    }

    return { uid: Number(uidText), gid: Number(gidText), home: home };
  }

  return null;
};
