import {
  fromJsonSchema,
  McpServer,
  type CallToolResult,
} from '@modelcontextprotocol/server';
import { HttpException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import type { ApiAnswer, Caller, McpApi } from './api';
import {
  argumentProblems,
  searchFunctions,
  type McpFunction,
} from './catalogue';
import { INSTRUCTIONS } from './instructions';
import { asSchema, type JsonSchema } from './json-schema';
import { LINK_MAX_LENGTH, LINK_MINUTES, signLink } from './links';
import type { Effect } from './operations';
import type { McpRequests } from './requests';

/** About 15,000 tokens; clients cut off longer answers without a word. */
const MAX_TEXT = 60_000;
const INLINE_FILE = 1024 * 1024;

export interface ToolContext {
  api: McpApi;
  requests: McpRequests;
  caller: Caller;
  /** Public address of /mcp, for file links. */
  address: string;
  secret: string;
  version: string;
}
type Arguments = Record<string, unknown>;

class ToolError extends Error {
  constructor(readonly body: Record<string, unknown>) {
    super(String(body.error));
  }
}

const HINTS: Record<string, string> = {
  insufficient_scope:
    'Diese Verbindung darf das nicht. Der Benutzer kann sie unter Einstellungen → Benutzer und Zugriff mit mehr Rechten neu anlegen.',
  owner_only: 'Das darf nur ein Inhaber.',
  unauthorized: 'Der Zugang ist abgelaufen oder widerrufen.',
  not_found: 'Diesen Eintrag gibt es nicht. ID mit der Listenfunktion prüfen.',
  rate_limited: 'Zu viele Aufrufe. Kurz warten.',
};

const text = (value: unknown): CallToolResult => ({
  content: [
    {
      type: 'text',
      text: typeof value === 'string' ? value : JSON.stringify(value),
    },
  ],
});
const refusal = (body: Record<string, unknown>): CallToolResult => {
  const hint = HINTS[String(body.error)];
  return {
    ...text(hint && !body.message ? { ...body, hint } : body),
    isError: true,
  };
};

/** Shortens the longest list of an answer and says so. */
export function fitted(value: unknown, max = MAX_TEXT): unknown {
  const size = JSON.stringify(value)?.length ?? 0;
  if (size <= max) return value;
  const root = Array.isArray(value) ? { items: value as unknown[] } : value;
  const lists = Object.entries(root as Record<string, unknown>)
    .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
    .map(([key, list]) => ({ key, list, size: JSON.stringify(list).length }))
    .sort((a, b) => b.size - a.size);
  const longest = lists[0];
  const room = longest ? max - 500 - (size - longest.size) : 0;
  if (!longest || room <= 0)
    return {
      error: 'answer_too_long',
      characters: size,
      hint: 'Die Antwort ist zu lang. Genauer filtern oder einen einzelnen Eintrag lesen.',
      fields: Object.keys(root as object),
    };
  let used = 0;
  const shown = longest.list.filter(
    (entry) => (used += JSON.stringify(entry).length + 1) <= room,
  );
  return {
    ...(root as object),
    [longest.key]: shown,
    _shortened: {
      field: longest.key,
      shown: shown.length,
      total: longest.list.length,
      hint: 'Gekürzt. Mit Filtern, page oder limit den Rest lesen.',
    },
  };
}

function failed(answer: ApiAnswer): Record<string, unknown> {
  const body = answer.json;
  return {
    status: answer.status,
    ...(typeof body === 'object' && body !== null && !Array.isArray(body)
      ? body
      : { error: 'request_failed' }),
  };
}

const TOOL_OF: Record<Effect, string> = {
  read: 'read',
  write: 'write',
  commit: 'commit',
};
const toolFor = (fn: McpFunction) =>
  fn.file
    ? 'download_file'
    : fn.upload === 'required'
      ? 'upload_file'
      : TOOL_OF[fn.effect];

const FUNCTION: JsonSchema = {
  type: 'string',
  description: 'Name aus search_functions, z. B. "invoices.get"',
};
const ARGUMENTS: JsonSchema = {
  type: 'object',
  description: 'Angaben laut describe_function, alle auf einer Ebene',
  additionalProperties: true,
};
const REQUEST_ID: JsonSchema = {
  type: 'string',
  format: 'uuid',
  description:
    'Neue UUID je Vorgang. Beim Wiederholen nach einem Abbruch dieselbe.',
};
const input = <T>(
  properties: Record<string, JsonSchema>,
  required: string[] = [],
) => fromJsonSchema<T>(asSchema({ properties, required }));

/** One server per request: it knows who is calling. */
export function buildServer(context: ToolContext): McpServer {
  const { api, caller } = context;
  const server = new McpServer(
    { name: 'openfibu', title: 'OpenFibu', version: context.version },
    { instructions: INSTRUCTIONS },
  );

  const find = (name: string): McpFunction => {
    const fn = api.catalogue.functions.get(name);
    if (!fn)
      throw new ToolError({
        error: 'unknown_function',
        function: name,
        similar: searchFunctions(
          api.catalogue,
          name.replaceAll('.', ' '),
          5,
        ).map((entry) => entry.name),
      });
    return fn;
  };
  /** The function with its arguments, checked by name and by tool. */
  const prepared = (
    tool: string,
    name: string,
    given: Arguments | undefined,
    fits: (fn: McpFunction) => boolean,
  ) => {
    const fn = find(name);
    if (!fits(fn))
      throw new ToolError({
        error: 'wrong_tool',
        message: `${fn.name} gehört zu ${toolFor(fn)}, nicht zu ${tool}.`,
        effect: fn.effect,
      });
    const args = given ?? {};
    const problems = argumentProblems(fn, args);
    if (problems) throw new ToolError(problems);
    return { fn, args };
  };
  const guarded =
    <T>(run: (args: T) => Promise<CallToolResult>) =>
    async (args: T): Promise<CallToolResult> => {
      try {
        return await run(args);
      } catch (error) {
        if (error instanceof ToolError) return refusal(error.body);
        if (error instanceof HttpException) {
          const body = error.getResponse();
          return refusal(
            typeof body === 'object'
              ? (body as Record<string, unknown>)
              : { error: body },
          );
        }
        throw error;
      }
    };
  const changing = async (
    fn: McpFunction,
    args: Arguments,
    requestId: string,
    file?: { filename: string; bytes: Buffer },
  ) => {
    const answer = await runOnce(context, fn, args, requestId, file);
    if (answer.status >= 400) return refusal(answer.body as Arguments);
    return text(
      fitted(
        answer.replayed ? { replayed: true, result: answer.body } : answer.body,
      ),
    );
  };

  server.registerTool(
    'overview',
    {
      title: 'Überblick',
      description:
        'Unternehmen, Rechte dieser Verbindung, offene Aufgaben und nächste Termine. Zuerst aufrufen.',
      inputSchema: input({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(async () => {
      const part = async (name: string) => {
        const answer = await api.call(caller, find(name), {});
        return answer.status < 400
          ? fitted(answer.json, 12_000)
          : failed(answer);
      };
      const [company, tasks, numbers, deadlines] = await Promise.all(
        [
          'company.profile',
          'overview.worklist',
          'overview.stats',
          'deadlines.list',
        ].map(part),
      );
      const { auth } = caller;
      const areas = new Map<string, number>();
      for (const name of api.catalogue.functions.keys()) {
        const area = name.split('.')[0];
        areas.set(area, (areas.get(area) ?? 0) + 1);
      }
      return text(
        fitted({
          connection: {
            user: auth.email,
            role: auth.role,
            may: {
              read: auth.scopes?.includes('read') ?? false,
              write: auth.scopes?.includes('write') ?? false,
              admin: auth.scopes?.includes('admin') ?? false,
            },
          },
          company,
          tasks,
          numbers,
          deadlines,
          areas: Object.fromEntries(areas),
        }),
      );
    }),
  );

  server.registerTool(
    'search_functions',
    {
      title: 'Funktionen suchen',
      description:
        'Sucht in allen Funktionen der Buchhaltung: Belege, Buchungen, Bank, Rechnungen, Mahnungen, Steuern, Abschluss. Kurze deutsche Stichworte.',
      inputSchema: input<{ query: string }>(
        { query: { type: 'string', description: 'z. B. "Rechnung senden"' } },
        ['query'],
      ),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(({ query }: { query: string }) => {
      const functions = searchFunctions(api.catalogue, query).map((fn) => ({
        function: fn.name,
        tool: toolFor(fn),
        summary: fn.summary,
        required: fn.schema.required,
      }));
      return Promise.resolve(
        text(
          functions.length
            ? { functions }
            : {
                functions,
                hint: 'Nichts gefunden. Andere Stichworte versuchen; Bereiche stehen in overview.areas.',
              },
        ),
      );
    }),
  );

  server.registerTool(
    'describe_function',
    {
      title: 'Funktion beschreiben',
      description:
        'Alle Angaben, Regeln und die nötige Vorprüfung von bis zu fünf Funktionen.',
      inputSchema: input<{ functions: string[] }>(
        {
          functions: {
            type: 'array',
            items: FUNCTION,
            minItems: 1,
            maxItems: 5,
          },
        },
        ['functions'],
      ),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(({ functions }: { functions: string[] }) =>
      Promise.resolve(
        text(
          functions.map((name) => {
            const fn = find(name);
            return {
              function: fn.name,
              tool: toolFor(fn),
              summary: fn.summary,
              ...(fn.notes ? { notes: fn.notes } : {}),
              ...(fn.checkFirst ? { check_first: fn.checkFirst } : {}),
              ...(fn.upload === 'optional' ? { with_file: 'upload_file' } : {}),
              // The API treats every POST as writing, also a check.
              ...(fn.effect === 'read' && fn.method !== 'GET'
                ? { needs: 'write (Schreibrecht), schreibt aber nichts' }
                : {}),
              arguments: asSchema(fn.schema),
            };
          }),
        ),
      ),
    ),
  );

  server.registerTool(
    'read',
    {
      title: 'Lesen',
      description: 'Führt eine lesende Funktion aus. Ändert nichts.',
      inputSchema: input<{ function: string; arguments?: Arguments }>(
        { function: FUNCTION, arguments: ARGUMENTS },
        ['function'],
      ),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(async (call: { function: string; arguments?: Arguments }) => {
      const { fn, args } = prepared(
        'read',
        call.function,
        call.arguments,
        (entry) => entry.effect === 'read' && !entry.file,
      );
      const answer = await api.call(caller, fn, args);
      if (answer.status >= 400) return refusal(failed(answer));
      if (answer.type.startsWith('application/json'))
        return text(fitted(answer.json));
      return textual(answer) && answer.bytes.length <= MAX_TEXT
        ? text(answer.bytes.toString('utf8'))
        : refusal({
            error: 'is_file',
            message: 'Das Ergebnis ist eine Datei. Nimm download_file.',
          });
    }),
  );

  for (const [effect, title, description, destructiveHint] of [
    [
      'write',
      'Entwurf oder Stammdaten ändern',
      'Legt Entwürfe, Kontakte, Belege und andere Angaben an oder ändert sie. Nichts davon ist verbindlich.',
      false,
    ],
    [
      'commit',
      'Verbindlich ausführen',
      'Führt aus, was sich nicht einfach zurücknehmen lässt: festschreiben, Rechnung ausstellen, E-Mail senden, stornieren, löschen. Nur mit Zustimmung des Benutzers zu genau diesem Vorgang.',
      true,
    ],
  ] as const)
    server.registerTool(
      effect,
      {
        title,
        description,
        inputSchema: input<{
          function: string;
          arguments?: Arguments;
          request_id: string;
        }>(
          { function: FUNCTION, arguments: ARGUMENTS, request_id: REQUEST_ID },
          ['function', 'request_id'],
        ),
        annotations: {
          readOnlyHint: false,
          destructiveHint,
          idempotentHint: true,
          openWorldHint: destructiveHint,
        },
      },
      guarded(
        async (call: {
          function: string;
          arguments?: Arguments;
          request_id: string;
        }) => {
          const { fn, args } = prepared(
            effect,
            call.function,
            call.arguments,
            (entry) => entry.effect === effect && entry.upload !== 'required',
          );
          return changing(fn, args, call.request_id);
        },
      ),
    );

  server.registerTool(
    'upload_file',
    {
      title: 'Datei hochladen',
      description:
        'Lädt einen Beleg, Kontoauszug, Anhang oder ein Logo hoch. Kleine Dateien direkt als content_base64. Sonst weglassen: Dann kommt eine Adresse zurück, an die die Datei gesendet wird.',
      inputSchema: input<{
        function?: string;
        filename: string;
        arguments?: Arguments;
        content_base64?: string;
        request_id: string;
      }>(
        {
          function: {
            type: 'string',
            description:
              'Standard documents.create (Beleg). Auch: banking.import_file, invoices.upload_attachment, contacts.upload_logo',
          },
          filename: { type: 'string', minLength: 1, maxLength: 200 },
          arguments: {
            ...ARGUMENTS,
            description:
              'Angaben laut describe_function; bei Belegen mindestens date',
          },
          content_base64: { type: 'string' },
          request_id: REQUEST_ID,
        },
        ['filename', 'request_id'],
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    guarded(
      async (call: {
        function?: string;
        filename: string;
        arguments?: Arguments;
        content_base64?: string;
        request_id: string;
      }) => {
        const { fn, args } = prepared(
          'upload_file',
          call.function ?? 'documents.create',
          call.arguments,
          (entry) => Boolean(entry.upload),
        );
        const { filename } = call;
        if (call.content_base64 !== undefined) {
          const bytes = Buffer.from(call.content_base64, 'base64');
          if (!bytes.length) throw new ToolError({ error: 'file_empty' });
          return changing(fn, args, call.request_id, { filename, bytes });
        }
        // The address must not be able to do more than this connection.
        if (!caller.auth.scopes?.includes('write'))
          throw new ToolError({ error: 'insufficient_scope' });
        if (!isUUID(call.request_id))
          throw new ToolError({ error: 'invalid_request_id' });
        const url = link(context, 'uploads', {
          kind: 'upload',
          function: fn.name,
          arguments: args,
          filename,
          requestId: call.request_id,
        });
        if (!url)
          throw new ToolError({
            error: 'arguments_too_long',
            message: 'Kürzere Angaben oder content_base64 verwenden.',
          });
        return text({
          upload_url: url,
          method: 'PUT',
          expires_in_minutes: LINK_MINUTES,
          example: `curl -T '<Datei>' '${url}'`,
          hint: 'Die Datei ist erst hochgeladen, wenn diese Adresse mit dem Ergebnis antwortet.',
        });
      },
    ),
  );

  server.registerTool(
    'download_file',
    {
      title: 'Datei laden',
      description:
        'Erzeugt oder lädt eine Datei: Rechnungs-PDF, XRechnung, Beleg, Auswertung als CSV, ELSTER-Datei. Antwortet mit einer kurz gültigen Adresse; Texte wie XML und CSV kommen direkt mit.',
      inputSchema: input<{
        function: string;
        arguments?: Arguments;
        inline?: boolean;
      }>(
        {
          function: FUNCTION,
          arguments: ARGUMENTS,
          inline: {
            type: 'boolean',
            description: 'true liefert die Datei selbst mit (bis 1 MB)',
          },
        },
        ['function'],
      ),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(
      async (call: {
        function: string;
        arguments?: Arguments;
        inline?: boolean;
      }) => {
        const { fn, args } = prepared(
          'download_file',
          call.function,
          call.arguments,
          (entry) => entry.effect === 'read',
        );
        const answer = await api.call(caller, fn, args);
        if (answer.status >= 400) return refusal(failed(answer));
        const url = link(context, 'files', {
          kind: 'file',
          function: fn.name,
          arguments: args,
        });
        const file = {
          filename: answer.filename ?? fileName(fn, answer),
          media_type: answer.type.split(';')[0],
          bytes: answer.bytes.length,
          ...(url ? { url, expires_in_minutes: LINK_MINUTES } : {}),
        };
        const small = answer.bytes.length <= INLINE_FILE;
        if (textual(answer) && answer.bytes.length <= MAX_TEXT)
          return text({ ...file, content: decoded(answer) });
        const result = text(
          url || (small && call.inline)
            ? file
            : { ...file, hint: 'Mit inline true kommt die Datei selbst mit.' },
        );
        if (small && (call.inline || !url))
          result.content.push({
            type: 'resource',
            resource: {
              uri: `openfibu://files/${randomUUID()}/${encodeURIComponent(file.filename)}`,
              mimeType: file.media_type,
              blob: answer.bytes.toString('base64'),
            },
          });
        return result;
      },
    ),
  );
  return server;
}

/** Runs a changing function once per request_id, also for an upload address. */
export async function runOnce(
  context: Pick<ToolContext, 'api' | 'requests' | 'caller'>,
  fn: McpFunction,
  args: Arguments,
  requestId: string,
  file?: { filename: string; bytes: Buffer },
) {
  if (!isUUID(requestId))
    throw new ToolError({
      error: 'invalid_request_id',
      message: 'request_id muss eine UUID sein.',
    });
  const keyed = fn.places.has('idempotency_key');
  const input =
    keyed && args.idempotency_key === undefined
      ? { ...args, idempotency_key: requestId }
      : args;
  return context.requests.once(
    context.caller.auth,
    {
      id: requestId,
      operation: fn.name,
      input: file
        ? [input, file.filename, file.bytes.toString('base64')]
        : input,
      repeatable: keyed,
    },
    async () => {
      const answer = await context.api.call(context.caller, fn, input, file);
      return {
        status: answer.status,
        body: answer.status >= 400 ? failed(answer) : (answer.json ?? null),
      };
    },
  );
}

const textual = (answer: ApiAnswer) =>
  /^(text\/|application\/(json|xml))|\+xml/.test(answer.type);
const decoded = (answer: ApiAnswer) =>
  answer.bytes.toString(/iso-8859/i.test(answer.type) ? 'latin1' : 'utf8');

function fileName(fn: McpFunction, answer: ApiAnswer): string {
  const kind = answer.type.split(';')[0].split(/[/+]/).at(-1) ?? 'bin';
  return `${fn.name.replace('.', '-')}.${kind}`;
}

function link(
  context: ToolContext,
  path: 'files' | 'uploads',
  content: Omit<Parameters<typeof signLink>[0], 'tokenId'>,
): string | undefined {
  const { tokenId } = context.caller.auth;
  if (!tokenId) return undefined;
  const url = `${context.address}/${path}/${signLink({ ...content, tokenId }, context.secret)}`;
  return url.length <= LINK_MAX_LENGTH ? url : undefined;
}
