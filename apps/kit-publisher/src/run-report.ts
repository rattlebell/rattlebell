import { escapeWorkflowMessage, formatWorkflowAnnotation } from '@rattlebell/contract/workflow-annotation';

export type RunReport = {
  level: 'info' | 'warning' | 'error';
  message: string;
};

export const formatRunReport = (report: RunReport): string =>
{
  return report.level === 'info'
    ? escapeWorkflowMessage(report.message)
    : formatWorkflowAnnotation({ level: report.level, message: report.message });
};
