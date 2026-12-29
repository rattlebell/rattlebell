type JsonSchemaNode = {
  // Read by no code: TypeScript's weak type check rejects a schema node with no key in common with this type.
  type?: string | string[] | undefined;
  description?: string | undefined;
  properties?: Record<string, JsonSchema> | undefined;
  additionalProperties?: JsonSchema | undefined;
  items?: JsonSchema | JsonSchema[] | undefined;
  anyOf?: JsonSchema[] | undefined;
  oneOf?: JsonSchema[] | undefined;
};

// true takes every value, and false none.
type JsonSchema = boolean | JsonSchemaNode;

type SchemaKey = {
  // From the root of the document, such as proof.axioms.
  path: string;
  // The first key of the path, such as proof.
  rootName: string;
  // The last key of the path, such as axioms.
  name: string;
  description: string | null;
};

// Every key a document of the schema can hold, at any depth. parentPath holds the keys from the root of the document down
// to the schema.
export const listSchemaKeys = (schema: JsonSchema, parentPath: string[] = []): SchemaKey[] =>
{
  if (typeof schema === 'boolean')
  {
    return [];
  }

  const ownKeys = Object.entries(schema.properties ?? {}).flatMap(([name, property]) =>
  {
    const keyPath = [...parentPath, name];
    const key: SchemaKey = {
      path: keyPath.join('.'),
      rootName: parentPath[0] ?? name,
      name: name,
      description: typeof property === 'boolean' ? null : property.description ?? null,
    };

    return [key, ...listSchemaKeys(property, keyPath)];
  });
  const innerSchemas = [
    schema.additionalProperties ?? [],
    schema.items ?? [],
    schema.anyOf ?? [],
    schema.oneOf ?? [],
  ].flat();

  return [...ownKeys, ...innerSchemas.flatMap((inner) => listSchemaKeys(inner, parentPath))];
};
