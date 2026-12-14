import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { spawn } from 'node:child_process';
import { TextDecoder } from 'node:util';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import type { DbExecutor } from '../common/audit';

export type BankDocumentTransaction = DbExecutor | Pick<PoolClient, 'query'>;
export type BankSourceFormat = 'camt' | 'mt940' | 'vivid';
export interface StageBankSourceInput {
  bytes: Buffer;
  format: BankSourceFormat;
  date: string;
}
export interface BankSourceDocument {
  document_id: string;
  path: string;
  sha256: string;
  bytes: number;
  format: BankSourceFormat;
  media_type: 'application/xml' | 'text/plain' | 'application/json';
}
export const BANK_SOURCE_MAX_BYTES = 10 * 1024 * 1024;

/** Adapts an already checked-out client; never acquires another connection. */
export function bankDocumentExecutor(tx: BankDocumentTransaction): DbExecutor {
  if ('execute' in tx) return tx;
  const dialect = new PgDialect();
  return {
    execute: async (query) => {
      const compiled = dialect.sqlToQuery(query as SQL);
      return tx.query(compiled.sql, compiled.params);
    },
  };
}

const invalid = () =>
  new UnprocessableEntityException({
    error: 'bank_source_invalid',
    message:
      'Das Bankoriginal ist kein unterstütztes CAMT-, MT940- oder Vivid-Original.',
  });

/** Well-formed XML and a bank-specific namespace/envelope, not invoice validation or XSD approval. */
async function validateCamt(bytes: Buffer): Promise<void> {
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw invalid();
  }
  if (
    /<!\s*(?:DOCTYPE|ENTITY)\b|<\?xml-stylesheet\b/i.test(xml) ||
    bytes.some((byte) => byte < 32 && ![9, 10, 13].includes(byte)) ||
    /<\?xml[^?]*encoding\s*=\s*['"](?!utf-8['"])[^'"]+['"]/i.test(xml)
  )
    throw invalid();
  const namespace = (family: string) =>
    `starts-with(namespace-uri(), 'urn:iso:std:iso:20022:tech:xsd:camt.${family}.001.')`;
  const branch = (family: string, envelope: string, entry: string) =>
    `/*[local-name()='Document' and ${namespace(family)}]/*[local-name()='${envelope}' and namespace-uri()=namespace-uri(..)]/*[local-name()='${entry}' and namespace-uri()=namespace-uri(..)]`;
  const expression = `boolean(${branch('052', 'BkToCstmrAcctRpt', 'Rpt')} | ${branch('053', 'BkToCstmrStmt', 'Stmt')} | ${branch('054', 'BkToCstmrDbtCdtNtfctn', 'Ntfctn')})`;
  const result = await new Promise<'valid' | 'invalid' | 'unavailable'>(
    (resolve) => {
      const child = spawn(
        process.env.XMLLINT_BIN ?? 'xmllint',
        ['--nonet', '--xpath', expression, '-'],
        { stdio: ['pipe', 'pipe', 'ignore'] },
      );
      let output = '';
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      child.on('error', () => {
        clearTimeout(timer);
        resolve('unavailable');
      });
      child.stdin.on('error', () => undefined);
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8');
        if (output.length > 64) child.kill('SIGKILL');
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve(code === 0 && output.trim() === 'true' ? 'valid' : 'invalid');
      });
      child.stdin.end(bytes);
    },
  );
  if (result === 'unavailable')
    throw new ConflictException({
      error: 'bank_source_validator_unavailable',
      message: 'Die Bankoriginal-Prüfung ist nicht verfügbar.',
    });
  if (result !== 'valid') throw invalid();
}

/** Envelope checks only. FinTS adapter owns transaction semantics and pagination completeness. */
function validateMt940(bytes: Buffer): void {
  let text = bytes.toString('latin1').replace(/\r\n?/g, '\n').trim();
  if (
    bytes.some(
      (byte) => (byte < 32 && ![9, 10, 13].includes(byte)) || byte === 127,
    )
  )
    throw invalid();
  // Some banks retain the SWIFT message envelope around the text block.
  if (text.startsWith('{')) {
    const wrapped = /^(?:\{[12]:[^{}\n]*\})*\{4:\n?([\s\S]*?)\n?-\}$/.exec(
      text,
    );
    if (!wrapped) throw invalid();
    text = wrapped[1].trim();
  }
  if (!text.startsWith(':20:')) throw invalid();
  const statements = text.split(/\n(?=:20:)/);
  for (const statement of statements) {
    let currentTag = '';
    for (const line of statement.split('\n')) {
      if (!line.trim()) continue;
      const field = /^:(\d{2}[A-Z]?):/.exec(line);
      if (field) currentTag = field[1];
      else if (!['61', '86'].includes(currentTag) || line.startsWith(':'))
        throw invalid();
    }
    const tags = [...statement.matchAll(/(?:^|\n):(\d{2}[A-Z]?):([^\n]*)/g)];
    const keys = tags.map((tag) => tag[1]);
    if (
      keys.some(
        (key) =>
          ![
            '20',
            '21',
            '25',
            '28',
            '28C',
            '60F',
            '60M',
            '61',
            '86',
            '62F',
            '62M',
            '64',
            '65',
          ].includes(key),
      )
    )
      throw invalid();
    const opening = keys.findIndex((key) => key === '60F' || key === '60M');
    const closing = keys.findIndex((key) => key === '62F' || key === '62M');
    if (
      keys.filter((key) => ['60F', '60M'].includes(key)).length !== 1 ||
      keys.filter((key) => ['62F', '62M'].includes(key)).length !== 1 ||
      opening < 3 ||
      closing <= opening ||
      keys.indexOf('25') < 1 ||
      keys.indexOf('25') >= opening ||
      keys.filter((key) => key === '25').length !== 1 ||
      keys.filter((key) => key === '28' || key === '28C').length !== 1 ||
      !keys.slice(1, opening).some((key) => key === '28C' || key === '28') ||
      keys.some(
        (key, index) => key === '61' && (index < opening || index > closing),
      ) ||
      tags.some((tag) => !tag[2].trim()) ||
      !/^[CD]\d{6}[A-Z]{3}\d+,\d*$/.test(tags[opening][2]) ||
      !/^[CD]\d{6}[A-Z]{3}\d+,\d*$/.test(tags[closing][2])
    )
      throw invalid();
  }
}

export function vividPage(bytes: Buffer) {
  let page: unknown;
  try {
    page = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw invalid();
  }
  if (
    !page ||
    typeof page !== 'object' ||
    !('transactions' in page) ||
    !Array.isArray(page.transactions) ||
    !('next_cursor' in page) ||
    (page.next_cursor !== null &&
      (typeof page.next_cursor !== 'string' || !page.next_cursor.trim())) ||
    Object.keys(page).some(
      (k) => k !== 'transactions' && k !== 'next_cursor',
    ) ||
    /vivid_sk_|"(?:authorization|api_key|access_token)"\s*:/i.test(
      JSON.stringify(page),
    )
  )
    throw invalid();
  return {
    transactions: page.transactions as unknown[],
    next: page.next_cursor,
  };
}

export async function validateBankSourceContent(
  bytes: Buffer,
  format: BankSourceFormat,
): Promise<BankSourceDocument['media_type']> {
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < 1 ||
    bytes.length > BANK_SOURCE_MAX_BYTES
  )
    throw invalid();
  if (format === 'camt') {
    await validateCamt(bytes);
    return 'application/xml';
  }
  if (format === 'vivid') {
    vividPage(bytes);
    return 'application/json';
  }
  if (format === 'mt940') {
    validateMt940(bytes);
    return 'text/plain';
  }
  throw invalid();
}
