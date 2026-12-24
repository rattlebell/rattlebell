export type RunReport = {
  level: 'info' | 'warning' | 'error';
  message: string;
};

// GitHub Actions reads each line of the log as a possible workflow command, so a message stays on one line; it turns
// the escapes of an annotation back into their characters.
const escapeWorkflowMessage = (message: string): string =>
{
  return message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
};

// GitHub Actions shows a line of the form ::warning:: or ::error:: as an annotation of the step.
export const formatRunReport = (report: RunReport): string =>
{
  const message = escapeWorkflowMessage(report.message);

  return report.level === 'info' ? message : `::${report.level}::${message}`;
};
