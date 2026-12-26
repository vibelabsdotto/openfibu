import { ConflictException, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import type { AuthContext } from '../auth/auth.types';

export interface Answer {
  status: number;
  body: unknown;
}
interface Row {
  operation: string;
  input_hash: string;
  status: number | null;
  response: unknown;
}

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, entry]) => [key, ordered(entry)]),
  );
}

/**
 * Makes a write over /mcp happen once. An agent that lost the answer sends the
 * same request_id again and gets the stored answer. Many routes have no
 * idempotency key of their own; those that have one keep checking it.
 */
@Injectable()
export class McpRequests {
  constructor(private readonly database: DatabaseService) {}

  async once(
    auth: AuthContext,
    request: {
      id: string;
      operation: string;
      input: unknown;
      /** The route itself recognizes a repetition by its idempotency key. */
      repeatable: boolean;
    },
    run: () => Promise<Answer>,
  ): Promise<Answer & { replayed: boolean }> {
    const { db } = this.database;
    const own = sql`token_id = ${auth.tokenId} and request_id = ${request.id}`;
    const hash = createHash('sha256')
      .update(JSON.stringify(ordered([request.operation, request.input])))
      .digest('hex');
    await db.execute(
      sql`delete from mcp_requests where created_at < now() - interval '7 days'`,
    );
    const claimed =
      await db.execute(sql`insert into mcp_requests (tenant_id, token_id, request_id, operation, input_hash)
        values (${auth.tenantId}, ${auth.tokenId}, ${request.id}, ${request.operation}, ${hash})
        on conflict do nothing returning request_id`);
    if (!claimed.rows.length) {
      const found = await db.execute(
        sql`select operation, input_hash, status, response from mcp_requests where ${own}`,
      );
      const row = found.rows[0] as unknown as Row | undefined;
      if (row && row.input_hash !== hash)
        throw new ConflictException({
          error: 'request_id_used',
          message: `Diese request_id gehört schon zu einem anderen Aufruf (${row.operation}). Neuer Vorgang, neue request_id.`,
        });
      if (row?.status != null)
        return { status: row.status, body: row.response, replayed: true };
      if (row && !request.repeatable)
        throw new ConflictException({
          error: 'request_outcome_unknown',
          message:
            'Dieser Aufruf läuft noch oder wurde unterbrochen. Lies zuerst nach, ob der Vorgang schon da ist. Nur wenn nicht, mit neuer request_id wiederholen.',
        });
    }
    const answer = await run();
    // A refused call has changed nothing; the corrected one may reuse the id.
    // After a server error only the route's own key knows what happened.
    if (answer.status >= 400 && (answer.status < 500 || request.repeatable))
      await db.execute(sql`delete from mcp_requests where ${own}`);
    else
      await db.execute(
        sql`update mcp_requests set status = ${answer.status}, response = ${JSON.stringify(answer.body ?? null)}::jsonb where ${own}`,
      );
    return { ...answer, replayed: false };
  }
}
