import { classSchema, type JsonSchema, type ObjectSchema } from './json-schema';
import { OPERATIONS, type Offered, type Operation } from './operations';
import type { Route } from './routes';

type Place = { in: 'path' | 'query' | 'body'; key: string };

/** One function an agent can call: a route with flat, named arguments. */
export interface McpFunction extends Offered {
  method: string;
  path: string;
  schema: ObjectSchema;
  places: Map<string, Place>;
  hasBody: boolean;
}
export interface BlockedRoute {
  route: string;
  reason: string;
}
export interface Catalogue {
  functions: Map<string, McpFunction>;
  blocked: BlockedRoute[];
}

/** What a field means when its DTO leaves the check to the service. */
const UNTYPED: [RegExp, JsonSchema][] = [
  [
    /_eur$/,
    { type: ['string', 'number'], description: 'Euro, z. B. "119.00"' },
  ],
  [
    /^(amount|net_price|tax_amount|gross)$/,
    {
      type: 'integer',
      description: 'In 1/10000 Euro: 10000 ist 1,00 €',
    },
  ],
  [
    /_(rate|rate_pct)$/,
    { type: ['string', 'number'], description: 'Prozent, z. B. "19"' },
  ],
  [/_(date|at|on|start|end)$|^date$/, { type: 'string', format: 'date' }],
  [/_id$/, { type: 'string', format: 'uuid' }],
];

function completed(name: string, schema: JsonSchema): JsonSchema {
  if (Object.keys(schema).length) return schema;
  return UNTYPED.find(([pattern]) => pattern.test(name))?.[1] ?? {};
}

/** Query DTOs read 'true' and 'false'; agents send booleans. */
function queryField(schema: JsonSchema): JsonSchema {
  const values = schema.enum;
  return Array.isArray(values) &&
    values.length === 2 &&
    values.includes('true') &&
    values.includes('false')
    ? { type: 'boolean' }
    : schema;
}

function offered(route: Route, operation: Offered): McpFunction {
  const properties: Record<string, JsonSchema> = {};
  const required = new Set<string>();
  const places = new Map<string, Place>();
  const add = (name: string, place: Place, schema: JsonSchema) => {
    if (operation.omit?.includes(name)) return;
    if (places.has(name))
      throw new Error(`mcp_argument_twice: ${operation.name}.${name}`);
    places.set(name, place);
    properties[name] = {
      ...completed(name, schema),
      ...operation.fields?.[name],
    };
  };

  for (const key of route.pathParams) {
    add(
      key,
      { in: 'path', key },
      /^id$|Id$|^key$/.test(key)
        ? { type: 'string', format: 'uuid' }
        : { type: 'string' },
    );
    required.add(key);
  }
  for (const key of route.queryParams) {
    const name = key.replaceAll('-', '_');
    // The CLI sends some names with a dash; the API reads both.
    if (name !== key && route.queryParams.includes(name)) continue;
    add(name, { in: 'query', key }, { type: 'string' });
  }
  const typed = [
    ['query', route.queryClass],
    ['body', route.bodyClass],
  ] as const;
  for (const [where, target] of typed) {
    if (!target) continue;
    const schema = classSchema(target);
    for (const [key, field] of Object.entries(schema.properties))
      add(
        key,
        { in: where, key },
        where === 'query' ? queryField(field) : field,
      );
    for (const key of schema.required) if (places.has(key)) required.add(key);
  }
  const open = route.openQuery ? 'query' : route.openBody ? 'body' : undefined;
  for (const key of Object.keys(operation.fields ?? {}))
    if (!places.has(key) && !operation.omit?.includes(key)) {
      if (!open) throw new Error(`mcp_unknown_field: ${operation.name}.${key}`);
      add(key, { in: open, key }, {});
    }
  for (const key of operation.required ?? []) {
    if (!places.has(key))
      throw new Error(`mcp_unknown_field: ${operation.name}.${key}`);
    required.add(key);
  }
  if (places.has('idempotency_key')) {
    required.delete('idempotency_key');
    properties.idempotency_key = {
      type: 'string',
      format: 'uuid',
      description: 'Weglassen: Es gilt die request_id.',
    };
  }
  return {
    ...operation,
    method: route.method,
    path: route.path,
    schema: { properties, required: [...required] },
    places,
    hasBody: route.method !== 'GET' && (!!route.bodyClass || route.openBody),
  };
}

/** Fails on every gap: a route without an entry and an entry without a route. */
export function buildCatalogue(
  routes: Map<string, Route>,
  operations: readonly Operation[] = OPERATIONS,
): Catalogue {
  const functions = new Map<string, McpFunction>();
  const blocked: BlockedRoute[] = [];
  const open = new Set(routes.keys());
  for (const operation of operations) {
    const route = routes.get(operation.route);
    if (!route) throw new Error(`mcp_unknown_route: ${operation.route}`);
    open.delete(operation.route);
    if ('blocked' in operation) {
      blocked.push({ route: operation.route, reason: operation.blocked });
      continue;
    }
    if (functions.has(operation.name))
      throw new Error(`mcp_function_twice: ${operation.name}`);
    functions.set(operation.name, offered(route, operation));
  }
  if (open.size)
    throw new Error(`mcp_unclassified_routes: ${[...open].join(', ')}`);
  for (const { name, checkFirst } of functions.values())
    if (checkFirst && functions.get(checkFirst)?.effect !== 'read')
      throw new Error(`mcp_unknown_check: ${name}`);
  return { functions, blocked };
}

export interface HttpCall {
  method: string;
  url: string;
  body?: Record<string, unknown>;
}

const written = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);

/** Sorts the flat arguments into path, query and body. */
export function httpCall(
  fn: McpFunction,
  args: Record<string, unknown>,
): HttpCall {
  let path = fn.path;
  const query = new URLSearchParams();
  const body: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(args)) {
    const place = fn.places.get(name);
    if (!place || value === undefined) continue;
    if (place.in === 'path')
      path = path.replace(
        new RegExp(`:${place.key}(?=/|$)`),
        encodeURIComponent(written(value)),
      );
    else if (place.in === 'body') body[place.key] = value;
    else if (value !== null) query.set(place.key, written(value));
  }
  const search = query.toString();
  return {
    method: fn.method,
    url: search ? `${path}?${search}` : path,
    ...(fn.hasBody ? { body } : {}),
  };
}

/** Problems with the names of the arguments. Values are checked by the API. */
export function argumentProblems(
  fn: McpFunction,
  args: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const unknown = Object.keys(args).filter((name) => !fn.places.has(name));
  const missing = fn.schema.required.filter(
    (name) => args[name] === undefined || args[name] === '',
  );
  // A path segment must not become another path.
  const path = [...fn.places].filter(
    ([name, place]) =>
      place.in === 'path' &&
      args[name] !== undefined &&
      !/^[\w.:-]+$/.test(written(args[name])),
  );
  if (!unknown.length && !missing.length && !path.length) return undefined;
  return {
    error: 'invalid_arguments',
    ...(unknown.length ? { unknown } : {}),
    ...(missing.length ? { missing } : {}),
    ...(path.length ? { invalid: path.map(([name]) => name) } : {}),
    allowed: [...fn.places.keys()],
  };
}

const SAME: Record<string, string> = {
  mwst: 'umsatzsteuer',
  ust: 'umsatzsteuer',
  ustva: 'umsatzsteuervoranmeldung',
  quittung: 'beleg',
  kassenbon: 'beleg',
  eingangsrechnung: 'beleg',
  kunde: 'kontakt',
  lieferant: 'kontakt',
  offerte: 'angebot',
  buchen: 'buchung',
  ueberweisung: 'bankumsatz',
  zahlungseingang: 'zahlung',
  guv: 'gewinn',
  afa: 'abschreibung',
  festschreiben: 'periods',
  spende: 'spendenquittung',
};

const plain = (value: string) =>
  value
    .toLowerCase()
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss');

/** Ranks functions by the words of the query; German endings are ignored. */
export function searchFunctions(
  catalogue: Catalogue,
  query: string,
  limit = 12,
): McpFunction[] {
  const stem = (word: string) => (word.length > 5 ? word.slice(0, -2) : word);
  // Each word with its synonym; a function needs only one of them.
  const words = plain(query)
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1)
    .map((word) => [word, SAME[word] ?? word].map(stem));
  const score = (fn: McpFunction) => {
    const name = plain(fn.name);
    const summary = plain(fn.summary);
    const rest = plain(`${fn.notes ?? ''} ${fn.path}`);
    const points = words.map((forms) =>
      Math.max(
        ...forms.map(
          (word) =>
            (name.includes(word) ? 5 : 0) +
            (summary.includes(word) ? 4 : 0) +
            (rest.includes(word) ? 1 : 0),
        ),
      ),
    );
    // A function that knows every word beats one that knows a word well.
    return points.reduce((sum, value) => sum + value + (value > 1 ? 10 : 0), 0);
  };
  return [...catalogue.functions.values()]
    .map((fn) => ({ fn, points: score(fn) }))
    .filter(({ points }) => points > 0)
    .sort((a, b) => b.points - a.points)
    .slice(0, limit)
    .map(({ fn }) => fn);
}
