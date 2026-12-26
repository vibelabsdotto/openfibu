import {
  Client,
  StreamableHTTPClientTransport,
  type OAuthClientProvider,
} from '@modelcontextprotocol/client';
import { randomUUID } from 'node:crypto';

type Input = Record<string, unknown>;
/** Parsed JSON of an answer; the tests know its shape. */

type Json = any;

/* eslint-disable @typescript-eslint/no-unsafe-assignment -- see Json */
/** A real MCP client with short names for the tools. */
export async function connect(
  baseURL: string,
  access: string | OAuthClientProvider,
  mode: 'legacy' | 'auto' = 'auto',
) {
  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseURL}/mcp`), {
      ...(typeof access === 'string'
        ? { requestInit: { headers: { Authorization: `Bearer ${access}` } } }
        : { authProvider: access }),
    }),
  );
  const tool = async (name: string, args: Input = {}) => {
    const result = await client.callTool({
      name,
      arguments: args,
    });
    const [first] = result.content;
    const text = first?.type === 'text' ? first.text : '';
    let json: Json = text;
    try {
      json = JSON.parse(text);
    } catch {
      // XML, CSV or a message of the SDK.
    }
    return { failed: result.isError === true, json, content: result.content };
  };
  const done = async (name: string, args: Input): Promise<Json> => {
    const { failed, json } = await tool(name, args);
    if (failed) throw new Error(`${name}: ${JSON.stringify(json)}`);
    return json;
  };
  const changing =
    (name: string) =>
    (fn: string, args: Input = {}, request_id: string = randomUUID()) =>
      done(name, { function: fn, arguments: args, request_id });
  return {
    client,
    tool,
    read: (fn: string, args: Input = {}) =>
      done('read', { function: fn, arguments: args }),
    write: changing('write'),
    commit: changing('commit'),
    upload: (args: Input) =>
      done('upload_file', { request_id: randomUUID(), ...args }),
    download: (fn: string, args: Input = {}, inline?: boolean) =>
      tool('download_file', { function: fn, arguments: args, inline }),
    close: () => client.close(),
  };
}
