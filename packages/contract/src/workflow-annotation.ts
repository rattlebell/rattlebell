// GitHub Actions reads each line of the log as a possible workflow command, so a message stays on one line; it turns
// the escapes of an annotation back into their characters.
export const escapeWorkflowMessage = (message: string): string =>
{
  return message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
};

// A colon ends the properties of a workflow command, and a comma ends one of them.
export const escapeWorkflowProperty = (value: string): string =>
{
  return escapeWorkflowMessage(value).replaceAll(':', '%3A').replaceAll(',', '%2C');
};

export type WorkflowAnnotationPlace = {
  // Absolute, or relative to the workspace of the job.
  filePath: string;
  line: number;
  column: number;
};

export type WorkflowAnnotation = {
  level: 'warning' | 'error';
  message: string;
  // GitHub Actions shows the level where none is given.
  title?: string;
  // Left out for an annotation of the step as a whole.
  place?: WorkflowAnnotationPlace;
};

const listAnnotationProperties = (annotation: WorkflowAnnotation): string[] =>
{
  const { place, title } = annotation;
  const placeProperties = place === undefined
    ? []
    : [`file=${escapeWorkflowProperty(place.filePath)}`, `line=${place.line}`, `col=${place.column}`];
  const titleProperties = title === undefined ? [] : [`title=${escapeWorkflowProperty(title)}`];

  return [...placeProperties, ...titleProperties];
};

// GitHub Actions shows a line of the form ::warning:: or ::error:: as an annotation of the step, at the place its
// properties name.
export const formatWorkflowAnnotation = (annotation: WorkflowAnnotation): string =>
{
  const properties = listAnnotationProperties(annotation);
  const propertiesText = properties.length === 0 ? '' : ` ${properties.join(',')}`;

  return `::${annotation.level}${propertiesText}::${escapeWorkflowMessage(annotation.message)}`;
};
