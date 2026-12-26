import { createHmac, timingSafeEqual } from 'node:crypto';

/** A signed address stands for one prepared call and expires quickly. */
export interface FileLink {
  kind: 'file' | 'upload';
  tokenId: string;
  function: string;
  arguments: Record<string, unknown>;
  filename?: string;
  requestId?: string;
  expires: number;
}
export const LINK_MINUTES = 10;
/** Longer addresses do not pass every proxy. */
export const LINK_MAX_LENGTH = 6000;

const signature = (payload: string, secret: string) =>
  createHmac('sha256', secret).update(`mcp-link-v1.${payload}`).digest();

export function signLink(
  link: Omit<FileLink, 'expires'>,
  secret: string,
  now = Date.now(),
): string {
  const payload = Buffer.from(
    JSON.stringify({ ...link, expires: now + LINK_MINUTES * 60_000 }),
  ).toString('base64url');
  return `${payload}.${signature(payload, secret).toString('base64url')}`;
}

export function readLink(
  signed: string,
  kind: FileLink['kind'],
  secret: string,
  now = Date.now(),
): FileLink | undefined {
  const [payload, mark, rest] = signed.split('.');
  if (!payload || !mark || rest !== undefined) return undefined;
  const given = Buffer.from(mark, 'base64url');
  const expected = signature(payload, secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return undefined;
  const link = JSON.parse(
    Buffer.from(payload, 'base64url').toString('utf8'),
  ) as FileLink;
  return link.kind === kind && link.expires > now ? link : undefined;
}
