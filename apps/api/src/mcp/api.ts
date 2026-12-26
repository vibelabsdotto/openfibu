import { Injectable } from '@nestjs/common';
import { HttpAdapterHost, ModulesContainer } from '@nestjs/core';
import type { RequestListener } from 'node:http';
import type { AuthContext } from '../auth/auth.types';
import { callInternally } from '../auth/internal-call';
import {
  buildCatalogue,
  httpCall,
  type Catalogue,
  type McpFunction,
} from './catalogue';
import { applicationRoutes } from './routes';

/** Who calls, and from where: the inner call is limited and logged the same. */
export interface Caller {
  auth: AuthContext;
  ip: string;
}
export interface ApiFile {
  filename: string;
  bytes: Buffer;
}
export interface ApiAnswer {
  status: number;
  type: string;
  filename?: string;
  bytes: Buffer;
  /** Parsed body of a JSON answer. */
  json?: unknown;
}

/**
 * Calls the API's own HTTP routes without a network: guards, validation,
 * tenant, audit and error texts are the ones CLI and web get.
 */
@Injectable()
export class McpApi {
  private known?: Catalogue;
  constructor(
    private readonly host: HttpAdapterHost,
    private readonly modules: ModulesContainer,
  ) {}

  get catalogue(): Catalogue {
    return (this.known ??= buildCatalogue(applicationRoutes(this.modules)));
  }

  async call(
    caller: Caller,
    fn: McpFunction,
    args: Record<string, unknown>,
    file?: ApiFile,
  ): Promise<ApiAnswer> {
    const { method, url, body } = httpCall(fn, args);
    const content = file
      ? await multipart(body ?? {}, file)
      : body
        ? {
            type: 'application/json',
            bytes: Buffer.from(JSON.stringify(body)),
          }
        : undefined;
    const app = this.host.httpAdapter.getInstance<RequestListener>();
    const response = await callInternally(app, caller, {
      method,
      url,
      ...content,
    });
    const type = String(response.headers['content-type'] ?? '');
    const answer: ApiAnswer = {
      status: response.status,
      type,
      filename: attachmentName(response.headers['content-disposition']),
      bytes: response.bytes,
    };
    // A file route has set the type of its file before it refuses.
    if (
      response.bytes.length &&
      (type.startsWith('application/json') || response.status >= 400)
    )
      answer.json = parsed(response.bytes);
    return answer;
  }
}

function parsed(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

async function multipart(fields: Record<string, unknown>, file: ApiFile) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields))
    if (value !== undefined && value !== null)
      form.set(name, typeof value === 'string' ? value : JSON.stringify(value));
  form.set('file', new Blob([new Uint8Array(file.bytes)]), file.filename);
  const request = new Request('http://localhost', {
    method: 'POST',
    body: form,
  });
  return {
    type: request.headers.get('content-type') ?? '',
    bytes: Buffer.from(await request.arrayBuffer()),
  };
}

function attachmentName(header: unknown): string | undefined {
  if (typeof header !== 'string') return undefined;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (encoded) return decodeURIComponent(encoded);
  return /filename="?([^";]+)"?/i.exec(header)?.[1];
}
