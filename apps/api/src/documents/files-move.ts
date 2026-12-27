import { sql, type SQL } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseService } from '../database/database.service';
import { invoiceLogoFile } from '../invoices/invoice-logo';
import {
  checkDocumentStorage,
  currentPlace,
  explainStorageError,
  isMissingOriginal,
  putDocumentOriginal,
  readDocumentOriginal,
} from './document-storage';
import { MAX_FILE_BYTES } from './stored-files';

type Db = DatabaseService['db'];
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** A column that carried whole files until 0080, and how its bytes read. */
interface FileColumn {
  table: string;
  /** What names the row, as text; tables without `id` have their own key. */
  key: SQL;
  column: string;
  /** Column of the same row with the hash the file must have. */
  hash: string;
  bytes: SQL;
  mediaType: string;
  /** Delivered from `stored_files` only, so an uploaded document with the same
   * content does not replace its own entry there. */
  issued?: true;
}
const base64 = (column: string) =>
  sql`decode(t.${sql.identifier(column)},'base64')`;
const text = (column: string) =>
  sql`convert_to(t.${sql.identifier(column)},'UTF8')`;
const ID = sql`t.id::text`;
const upload = (table: string, hash: string, key = ID): FileColumn => ({
  table,
  key,
  column: 'content_base64',
  hash,
  bytes: base64('content_base64'),
  mediaType: 'application/octet-stream',
});
const pdf = (table: string, column: string): FileColumn => ({
  table,
  key: ID,
  column,
  hash: 'pdf_sha256',
  bytes: base64(column),
  mediaType: 'application/pdf',
  issued: true,
});
const xml = (table: string): FileColumn => ({
  table,
  key: ID,
  column: 'finalized_xml',
  hash: 'xml_sha256',
  bytes: text('finalized_xml'),
  mediaType: 'application/xml',
  issued: true,
});
const COLUMNS: readonly FileColumn[] = [
  upload('booking_evidence', 'document_sha256'),
  upload(
    'closing_documents',
    'content_sha256',
    sql`t.closing_id::text||'/'||t.document_id::text`,
  ),
  upload('invoice_service_contracts', 'document_sha256'),
  upload('invoice_service_events', 'document_sha256'),
  pdf('invoices', 'finalized_pdf_b64'),
  xml('invoices'),
  pdf('invoice_corrections', 'finalized_pdf_b64'),
  xml('invoice_corrections'),
  pdf('invoice_tax_supplements', 'finalized_pdf_b64'),
  pdf('donation_receipts', 'pdf_b64'),
];

/** The same files inside audit images: key, its hash in the same image. */
const AUDIT_KEYS = [
  ['content_base64', 'document_sha256', 'application/octet-stream'],
  ['finalized_pdf_b64', 'pdf_sha256', 'application/pdf'],
  ['finalized_xml', 'xml_sha256', 'application/xml'],
  ['pdf_b64', 'pdf_sha256', 'application/pdf'],
] as const;

/** Rows emptied in one transaction, together with their audit event. */
const BATCH = 100;

export interface MoveProblem {
  table: string;
  id: string;
  reason:
    | 'content_differs_from_hash'
    | 'hash_missing'
    | 'file_not_confirmed_in_storage'
    | 'file_missing'
    | 'name_not_movable'
    | 'reference_invalid';
}
export interface MoveReport {
  dry_run: boolean;
  /** Per place: rows whose copy is gone (or would go) and its size. */
  moved: Record<string, { rows: number; bytes: number }>;
  /** Files that had to be put into the storage; the rest was there already. */
  uploaded: { files: number; bytes: number };
  /** Files that lay in a former storage and are now in the current one too. */
  copied: { files: number; bytes: number };
  /** Files that already lie where DOCUMENT_STORAGE points. */
  in_place: number;
  problems: MoveProblem[];
  /** Files inside frozen closing and filing snapshots stay as they are. */
  frozen_snapshots: { rows: number; bytes: number };
}
interface Candidate {
  id: string;
  hash: string | null;
  size: number;
  valid: boolean;
  load: SQL;
  mediaType: string;
  issued?: true;
}

const sha256 = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');

/**
 * Brings every file to where DOCUMENT_STORAGE points: first those old releases
 * kept in the database, then those that lie in a former folder or bucket.
 * Can be stopped and repeated at any time: a file is uploaded and registered
 * first, read back once and compared, and only then its copies are emptied.
 * Copies in a former folder or bucket stay, and so does every reference.
 * What does not match its own hash, or cannot be read back, stays and is
 * reported. Needs the migration role; the API's role may not change these rows.
 */
export async function moveFiles(
  db: Db,
  { dryRun }: { dryRun: boolean },
): Promise<MoveReport> {
  const report: MoveReport = {
    dry_run: dryRun,
    moved: {},
    uploaded: { files: 0, bytes: 0 },
    copied: { files: 0, bytes: 0 },
    in_place: 0,
    problems: [],
    frozen_snapshots: { rows: 0, bytes: 0 },
  };
  // A dry run would otherwise promise uploads to a storage nobody can reach.
  await checkDocumentStorage();
  const tenants = await db.execute(sql`select id from tenants order by id`);
  for (const { id } of tenants.rows as { id: string }[])
    await moveTenant(db, id, dryRun, report);
  // Its own round, so that a storage that fails here leaves the first one done.
  for (const { id } of tenants.rows as { id: string }[])
    await copyFormerFiles(db, id, dryRun, report);
  // `length` counts characters; base64 needs four of them for three bytes.
  const frozen = await db.execute(sql`select count(*)::int as rows,
      coalesce(sum(size),0)::bigint as bytes from (
      select sum(length(f.value#>>'{}'))*3/4 as size from (
        select 'closing_records' as source,id,snapshot from closing_records
        union all select 'filing_records',id,snapshot from filing_records
        union all select 'audit_events',id,after from audit_events where entity in ('closing','filing')
      ) s cross join (values ${sql.join(
        AUDIT_KEYS.map(
          ([key]) =>
            sql`(${`strict $.**.${key} ? (@.type()=="string")`}::jsonpath)`,
        ),
        sql`,`,
      )}) k(path)
      cross join lateral jsonb_path_query(s.snapshot,k.path) f(value)
      group by s.source,s.id) x`);
  const { rows, bytes } = frozen.rows[0] as { rows: number; bytes: string };
  report.frozen_snapshots = { rows, bytes: Number(bytes) };
  return report;
}

async function moveTenant(
  db: Db,
  tenant: string,
  dryRun: boolean,
  report: MoveReport,
): Promise<void> {
  /** Files read back from the storage in this run, by use and hash. */
  const confirmed = new Map<string, boolean>();
  const inStorage = async (file: Candidate & { hash: string }) => {
    const key = `${file.issued ? 'issued' : 'copy'}:${file.hash}`;
    const known = confirmed.get(key);
    if (known !== undefined) return known;
    const ok = await confirmFile(db, tenant, file, dryRun, report);
    confirmed.set(key, ok);
    return ok;
  };
  const problem = (table: string, id: string, reason: MoveProblem['reason']) =>
    void report.problems.push({ table, id, reason });
  const check = async (table: string, file: Candidate): Promise<boolean> => {
    if (!file.hash) problem(table, file.id, 'hash_missing');
    else if (!file.valid) problem(table, file.id, 'content_differs_from_hash');
    else if (await inStorage({ ...file, hash: file.hash })) return true;
    else problem(table, file.id, 'file_not_confirmed_in_storage');
    return false;
  };
  const count = (place: string, rows: number, bytes: number) => {
    const sum = (report.moved[place] ??= { rows: 0, bytes: 0 });
    sum.rows += rows;
    sum.bytes += bytes;
  };

  for (const source of COLUMNS) {
    const table = sql.identifier(source.table);
    const column = sql.identifier(source.column);
    const hash = sql.identifier(source.hash);
    const place = `${source.table}.${source.column}`;
    const found =
      await db.execute(sql`select ${source.key} as id,t.${hash} as hash,
        octet_length(${source.bytes}) as size,
        coalesce(encode(sha256(${source.bytes}),'hex')=t.${hash},false) as valid
      from ${table} t where t.tenant_id=${tenant} and t.${column} is not null
      order by 1`);
    const ready: Candidate[] = [];
    for (const row of found.rows as Omit<
      Candidate,
      'load' | 'mediaType' | 'issued'
    >[]) {
      const file = {
        ...row,
        mediaType: source.mediaType,
        issued: source.issued,
        load: sql`select ${source.bytes} as content from ${table} t
          where t.tenant_id=${tenant} and ${source.key}=${row.id}`,
      };
      if (await check(place, file)) ready.push(file);
    }
    for (const batch of batches(ready)) {
      const bytes = batch.reduce((n, file) => n + file.size, 0);
      if (!dryRun)
        await db.transaction(async (tx) => {
          const emptied = await tx.execute(sql`update ${table} t
            set ${column}=null where t.tenant_id=${tenant}
              and ${source.key}=any(${idArray(batch)})
              and encode(sha256(${source.bytes}),'hex')=t.${hash}`);
          expectRows(emptied.rowCount, batch.length);
          await logMove(tx, tenant, place, batch.length, bytes);
        });
      count(place, batch.length, bytes);
    }
  }
  await moveAuditCopies(db, tenant, dryRun, check, count);
}

/** Last step: the copies in the audit log. Only the file keys leave an image,
 * and only if every file in the row is confirmed; the rest of the row, with
 * the hashes, stays exactly as it was written. */
async function moveAuditCopies(
  db: Db,
  tenant: string,
  dryRun: boolean,
  check: (table: string, file: Candidate) => Promise<boolean>,
  count: (place: string, rows: number, bytes: number) => void,
): Promise<void> {
  const place = 'audit_events';
  const found = await db.execute(sql`select t.id,s.side,k.key,k.media_type,
      s.image->>k.hash as hash,octet_length(b.content) as size,
      coalesce(encode(sha256(b.content),'hex')=s.image->>k.hash,false) as valid
    from audit_events t
    cross join lateral (values('before',t.before),('after',t.after)) s(side,image)
    join (values ${sql.join(
      AUDIT_KEYS.map((entry) => sql`(${entry[0]},${entry[1]},${entry[2]})`),
      sql`,`,
    )}) k(key,hash,media_type) on jsonb_typeof(s.image->k.key)='string'
    cross join lateral (select case when k.key='finalized_xml'
      then convert_to(s.image->>k.key,'UTF8')
      else decode(s.image->>k.key,'base64') end as content) b
    where t.tenant_id=${tenant} order by t.occurred_at,t.id,s.side,k.key`);
  const rows = new Map<string, { id: string; size: number; ready: boolean }>();
  for (const file of found.rows as unknown as (Candidate & {
    side: 'before' | 'after';
    key: string;
    media_type: string;
  })[]) {
    const image = sql`t.${sql.identifier(file.side)}->>${file.key}`;
    const ok = await check(place, {
      ...file,
      mediaType: file.media_type,
      load: sql`select ${
        file.key === 'finalized_xml'
          ? sql`convert_to(${image},'UTF8')`
          : sql`decode(${image},'base64')`
      } as content from audit_events t where t.tenant_id=${tenant} and t.id=${file.id}`,
    });
    const row = rows.get(file.id) ?? { id: file.id, size: 0, ready: true };
    rows.set(file.id, {
      ...row,
      size: row.size + file.size,
      ready: row.ready && ok,
    });
  }
  const keys = sql`array[${sql.join(
    AUDIT_KEYS.map(([key]) => sql`${key}`),
    sql`,`,
  )}]::text[]`;
  // A key without a file (null) is not a copy and stays in the image.
  const without = (side: 'before' | 'after') => {
    const image = sql`t.${sql.identifier(side)}`;
    return sql`case when jsonb_typeof(${image})='object' then ${image}-array(
      select k from unnest(${keys}) k where jsonb_typeof(${image}->k)='string')
      else ${image} end`;
  };
  for (const batch of batches([...rows.values()].filter((row) => row.ready))) {
    const bytes = batch.reduce((n, row) => n + row.size, 0);
    if (!dryRun)
      await db.transaction(async (tx) => {
        const emptied = await tx.execute(sql`update audit_events t
          set before=${without('before')},after=${without('after')}
          where t.tenant_id=${tenant} and t.id=any(${idArray(batch)}::uuid[])`);
        expectRows(emptied.rowCount, batch.length);
        await logMove(tx, tenant, place, batch.length, bytes);
      });
    count(place, batch.length, bytes);
  }
}

interface KnownFile {
  table: string;
  id: string;
  path: string;
  hash: string | null;
}

/** Every file of a tenant that lies outside the database. */
async function knownFiles(
  db: Db,
  tenant: string,
  report: MoveReport,
): Promise<KnownFile[]> {
  const files = await db.execute(sql`
    select 'documents' as table,id::text,path,content_sha256 as hash
      from documents where tenant_id=${tenant} and path<>''
    union all
    select 'stored_files',sha256,path,sha256 from stored_files where tenant_id=${tenant}`);
  // Issued invoices keep the logo they were written with.
  const logos = await db.execute(sql`
    select min(t) as table,min(id) as id,reference from (
      select 'company_details' as t,contact_id::text as id,logo_path as reference
        from company_details where tenant_id=${tenant}
      union all
      select 'invoices',id::text,seller_snapshot->>'logo_path'
        from invoices where tenant_id=${tenant}
    ) l where reference like 'invoice-logo:%' group by reference`);
  const known = files.rows as unknown as KnownFile[];
  for (const { table, id, reference } of logos.rows as {
    table: string;
    id: string;
    reference: string;
  }[])
    try {
      known.push({ table, id, ...invoiceLogoFile(reference, tenant) });
    } catch {
      report.problems.push({ table, id, reason: 'reference_invalid' });
    }
  // Each file once: two copies of the same one would get into each other's way.
  return [...new Map(known.map((file) => [file.path, file])).values()];
}

/** Files on their way at the same time; most of the time goes into waiting. */
const COPIES = 8;

async function copyFormerFiles(
  db: Db,
  tenant: string,
  dryRun: boolean,
  report: MoveReport,
): Promise<void> {
  const copy = async ({ table, id, path, hash }: KnownFile) => {
    const problem = (reason: MoveProblem['reason']) =>
      void report.problems.push({ table, id, reason });
    const place = currentPlace(path, tenant);
    if (!place) return problem('name_not_movable');
    if (await place.exists()) {
      report.in_place += 1;
      return;
    }
    const content = await readIfThere(path, tenant);
    if (!content) return problem('file_missing');
    const actual = sha256(content);
    if (hash !== null && actual !== hash)
      return problem('content_differs_from_hash');
    if (!dryRun) {
      await place.write(content);
      if (sha256(await place.read()) !== actual)
        return problem('file_not_confirmed_in_storage');
    }
    report.copied.files += 1;
    report.copied.bytes += content.length;
  };
  const waiting = (await knownFiles(db, tenant, report)).values();
  await Promise.all(
    Array.from({ length: COPIES }, async () => {
      for (const file of waiting) await copy(file);
    }),
  ).catch((error: unknown) => {
    throw explainStorageError(error);
  });
}

/** True once the storage has returned exactly this file. */
async function confirmFile(
  db: Db,
  tenant: string,
  file: Candidate & { hash: string },
  dryRun: boolean,
  report: MoveReport,
): Promise<boolean> {
  const known = await db.execute(sql`
    select path from stored_files where tenant_id=${tenant} and sha256=${file.hash}
    union all
    select path from documents where not ${file.issued === true}
      and tenant_id=${tenant} and content_sha256=${file.hash} and path<>''`);
  for (const { path } of known.rows as { path: string }[])
    if (await holds(path, tenant, file.hash)) return true;
  // A registered file that does not read back must not be covered by a second
  // one; an uploaded document is another record and does not block the upload.
  const registered = await db.execute(
    sql`select 1 from stored_files where tenant_id=${tenant} and sha256=${file.hash}`,
  );
  if (registered.rows.length) return false;
  const uploaded = () => {
    report.uploaded.files += 1;
    report.uploaded.bytes += file.size;
    return true;
  };
  if (dryRun) return uploaded();
  const loaded = await db.execute(file.load);
  const content = (loaded.rows[0] as { content: Buffer } | undefined)?.content;
  if (!content?.length || sha256(content) !== file.hash) return false;
  const path = await putDocumentOriginal(content, tenant, MAX_FILE_BYTES);
  if (!(await holds(path, tenant, file.hash))) return false;
  await db.execute(sql`insert into stored_files(tenant_id,sha256,bytes,media_type,path)
    values (${tenant},${file.hash},${content.length},${file.mediaType},${path})`);
  return uploaded();
}

/** Only a file that is not there counts as absent. A storage that does not
 * answer ends the run, which can be repeated. */
const readIfThere = (path: string, tenant: string) =>
  readDocumentOriginal(path, tenant).catch((error: unknown) => {
    if (isMissingOriginal(error)) return null;
    throw error;
  });

async function holds(path: string, tenant: string, hash: string) {
  const content = await readIfThere(path, tenant);
  return content !== null && sha256(content) === hash;
}

/** One event per batch with counts only. It names no record IDs: the delete
 * checks would take a named document for a used one. */
async function logMove(
  tx: Tx,
  tenant: string,
  place: string,
  rows: number,
  bytes: number,
): Promise<void> {
  await tx.execute(sql`insert into audit_events
      (id,tenant_id,actor,action,entity,entity_id,reason,after,occurred_at)
    values (${randomUUID()},${tenant},'files-move','files.move','stored_file',null,
      'Dateikopien aus der Datenbank entfernt. Die Dateien liegen geprüft im Dokumentenspeicher, die Prüfsummen bleiben in der Zeile.',
      ${JSON.stringify({ place, rows, bytes })}::jsonb,clock_timestamp())`);
}

const idArray = (rows: readonly { id: string }[]) =>
  sql`array[${sql.join(
    rows.map((row) => sql`${row.id}`),
    sql`,`,
  )}]::text[]`;

function batches<T>(rows: readonly T[]): T[][] {
  const result: T[][] = [];
  for (let at = 0; at < rows.length; at += BATCH)
    result.push(rows.slice(at, at + BATCH));
  return result;
}

function expectRows(changed: number | null, wanted: number): void {
  if (changed !== wanted) throw new Error('files_move_rows_changed_meanwhile');
}
