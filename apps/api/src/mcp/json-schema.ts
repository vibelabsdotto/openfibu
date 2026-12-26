import { createRequire } from 'node:module';
import { getMetadataStorage, ValidationTypes } from 'class-validator';
import type { ValidationMetadata } from 'class-validator/types/metadata/ValidationMetadata';

/** class-transformer keeps the `@Type()` of a field here; no public getter. */
const { defaultMetadataStorage } = createRequire(__filename)(
  'class-transformer/cjs/storage',
) as {
  defaultMetadataStorage: {
    findTypeMetadata(
      target: unknown,
      property: string,
    ): { typeFunction(): unknown } | undefined;
  };
};

export type JsonSchema = Record<string, unknown>;
type Class = abstract new (...args: never[]) => unknown;

export interface ObjectSchema {
  properties: Record<string, JsonSchema>;
  required: string[];
}

/** Rule name and arguments of one class-validator decorator. */
function rule(meta: ValidationMetadata): { name: string; args: unknown[] } {
  return {
    name:
      meta.type === ValidationTypes.CUSTOM_VALIDATION
        ? (meta.name ?? '')
        : meta.type,
    args: meta.constraints ?? [],
  };
}

const DATE = '^\\d{4}-\\d{2}-\\d{2}$';

/** The part of a schema one rule adds to a single value. */
function valueSchema(name: string, args: unknown[]): JsonSchema {
  switch (name) {
    case 'isString':
      return { type: 'string' };
    case 'isNotEmpty':
      return { minLength: 1 };
    case 'isBoolean':
      return { type: 'boolean' };
    case 'isInt':
      return { type: 'integer' };
    case 'isNumber':
      return { type: 'number' };
    case 'isObject':
      return { type: 'object' };
    case 'isUuid':
      return { type: 'string', format: 'uuid' };
    case 'isEmail':
      return { type: 'string', format: 'email' };
    case 'isDateString':
    case 'isIso8601':
      return { type: 'string', format: 'date' };
    case 'isIn':
      return { enum: args[0] };
    case 'isEnum':
      return { enum: args[1] };
    case 'equals':
      return { const: args[0] };
    case 'min':
      return { minimum: args[0] };
    case 'max':
      return { maximum: args[0] };
    case 'minLength':
      return { minLength: args[0] };
    case 'maxLength':
      return { maxLength: args[0] };
    case 'isLength':
      return { minLength: args[0], maxLength: args[1] };
    case 'matches': {
      const pattern = args[0] instanceof RegExp ? args[0].source : '';
      return pattern === DATE
        ? { type: 'string', format: 'date' }
        : { type: 'string', pattern };
    }
    default:
      return {};
  }
}

function listSchema(name: string, args: unknown[]): JsonSchema {
  switch (name) {
    case 'isArray':
      return { type: 'array' };
    case 'arrayMinSize':
      return { type: 'array', minItems: args[0] };
    case 'arrayMaxSize':
      return { type: 'array', maxItems: args[0] };
    case 'arrayUnique':
      return { type: 'array', uniqueItems: true };
    default:
      return {};
  }
}

/**
 * JSON Schema of a request class, read from the same decorators the
 * ValidationPipe enforces. Fields the API checks later in its services carry
 * no type here; their meaning comes from the operation notes.
 */
export function classSchema(target: Class, seen: Class[] = []): ObjectSchema {
  const metadatas = getMetadataStorage().getTargetValidationMetadatas(
    target,
    '',
    false,
    false,
  );
  const fields = new Map<string, ValidationMetadata[]>();
  for (const meta of metadatas)
    fields.set(meta.propertyName, [
      ...(fields.get(meta.propertyName) ?? []),
      meta,
    ]);
  const schema: ObjectSchema = { properties: {}, required: [] };
  for (const [field, metas] of fields) {
    const property: JsonSchema = {};
    const items: JsonSchema = {};
    let optional = false;
    let checked = false;
    let nested = false;
    for (const meta of metas) {
      const { name, args } = rule(meta);
      if (
        name === ValidationTypes.CONDITIONAL_VALIDATION ||
        name === 'isOptional'
      ) {
        optional = true;
        continue;
      }
      if (name === ValidationTypes.WHITELIST) continue;
      checked = true;
      if (name === ValidationTypes.NESTED_VALIDATION) {
        nested = true;
        if (meta.each) property.type = 'array';
        continue;
      }
      Object.assign(property, listSchema(name, args));
      Object.assign(meta.each ? items : property, valueSchema(name, args));
      if (meta.each) property.type = 'array';
    }
    if (nested) {
      const type = defaultMetadataStorage.findTypeMetadata(target, field);
      const child = type?.typeFunction() as Class | undefined;
      if (child && !seen.includes(child)) {
        const object = asSchema(classSchema(child, [...seen, target]));
        Object.assign(property.type === 'array' ? items : property, object);
      }
    }
    if (Object.keys(items).length) property.items = items;
    schema.properties[field] = property;
    if (checked && !optional) schema.required.push(field);
  }
  return schema;
}

export function asSchema(schema: ObjectSchema): JsonSchema {
  return {
    type: 'object',
    properties: schema.properties,
    ...(schema.required.length ? { required: schema.required } : {}),
    additionalProperties: false,
  };
}
