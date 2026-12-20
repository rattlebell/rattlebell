const CI_VALUES_THAT_NAME_NO_CI = ['', '0', 'false'];

// A CI system sets CI; a value that is empty, 0, or false, in any case of its letters, names no CI.
export const isCiEnvironment = (env: Record<string, string>): boolean =>
{
  const value = env['CI'];

  if (value === undefined)
  {
    return false;
  }

  return !CI_VALUES_THAT_NAME_NO_CI.includes(value.toLowerCase());
};
