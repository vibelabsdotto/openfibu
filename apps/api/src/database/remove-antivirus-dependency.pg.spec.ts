import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';

const TARGET = 'postgres://postgres@127.0.0.1:55436/vibeaccounting_dev';
const MIGRATION = '0046_remove_antivirus_dependency.sql';

/** Actual SQL migrations and triggers. Only this random schema is written.
 * No startup/seed runner, public grants, external scanner or service control. */
describe('Original evidence without antivirus dependencies on PostgreSQL', () => {
  const schema = 'no_av_' + randomUUID().replaceAll('-', '');
  let admin: Client;
  let db: Client;
  let created = false;
  const tenant = randomUUID();
  const actor = 'original@synthetic.invalid';
  const bytes = Buffer.from('Synthetic immutable original, not a scan result.');
  const sha = createHash('sha256').update(bytes).digest('hex');
  let preserved = false;
  let rejectedDrift = false;
  let historicalDocument: string;
  const changed = [
    'asset_disposal_link_guard',
    'banking_source_guard',
    'booking_evidence_valid',
    'booking_evidence_write_guard',
    'closing_document_guard',
    'filing_event_guard',
    'invoice_attachment_document_guard',
    'invoice_attachment_finalize_guard',
    'invoice_attachment_guard',
    'invoice_credit_evidence_guard',
    'invoice_refund_guard',
    'monthly_service_write_guard',
  ].sort();

  async function functions() {
    return (
      await db.query<{ name: string; source: string; attributes: unknown }>(
        `SELECT proname AS name, prosrc AS source, to_jsonb(p)-'prosrc' AS attributes
       FROM pg_proc p WHERE pronamespace=$1::regnamespace ORDER BY oid`,
        [schema],
      )
    ).rows;
  }

  async function snapshot() {
    return {
      documents: (
        await db.query('SELECT to_jsonb(d) AS row FROM documents d ORDER BY id')
      ).rows,
      audit: (
        await db.query(
          'SELECT to_jsonb(a) AS row FROM audit_events a ORDER BY id',
        )
      ).rows,
      triggers: (
        await db.query(
          `SELECT to_jsonb(t) AS row FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace=$1::regnamespace ORDER BY t.oid`,
          [schema],
        )
      ).rows,
      constraints: (
        await db.query(
          'SELECT to_jsonb(c) AS row FROM pg_constraint c WHERE connamespace=$1::regnamespace ORDER BY oid',
          [schema],
        )
      ).rows,
      columns: (
        await db.query(
          `SELECT to_jsonb(a) AS row FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE c.relnamespace=$1::regnamespace ORDER BY a.attrelid,a.attnum`,
          [schema],
        )
      ).rows,
      tableAcls: (
        await db.query(
          `SELECT oid,relname,relowner,relacl FROM pg_class WHERE relnamespace=$1::regnamespace ORDER BY oid`,
          [schema],
        )
      ).rows,
    };
  }

  // Independent, narrowly enumerated semantic diff. Whitespace-only line
  // joins and the one obsolete comment are the only non-predicate changes.
  function withoutAv(source: string) {
    return source
      .replace(/ {2}-- Scan changes remain possible\.[^]*?failed scan\.\n/, '')
      .replace(/(?:evidence|doc|d)\.quarantined OR /g, '')
      .replace(/ AND NOT (?:d\.)?quarantined/g, '')
      .replace(/ OR d\.quarantined/g, '')
      .replace(
        / OR d\.extracted_json->'scan'->>'status' IS DISTINCT FROM 'clean'/g,
        '',
      )
      .replace(/ AND d\.extracted_json->'scan'->>'status'='clean'/g, '')
      .replace(
        /\s+OR d\.extracted_json->'scan'->>'source_sha256' IS DISTINCT FROM (?:NEW|a)\.document_sha256/g,
        '',
      )
      .replace(
        "(NOT journal_restore_allowed() AND (d.path=''))",
        "(NOT journal_restore_allowed() AND d.path='')",
      )
      .replace(/\s+/g, ' ')
      .trim();
  }

  beforeAll(async () => {
    if (process.env.VA_ISO_DB !== TARGET)
      throw new Error('unsafe_test_database');
    admin = new Client({ connectionString: TARGET });
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    const url = new URL(TARGET);
    url.searchParams.set('options', `-c search_path=${schema}`);
    db = new Client({ connectionString: url.toString() });
    await db.connect();
    expect((await db.query('SELECT current_schema() AS name')).rows).toEqual([
      { name: schema },
    ]);
    const directory = join(__dirname, '../../drizzle');
    for (const file of (await readdir(directory))
      .filter((f) => /^\d+.*\.sql$/.test(f) && f < MIGRATION)
      .sort()) {
      await db.query(
        (await readFile(join(directory, file), 'utf8')).replaceAll(
          '"public".',
          `"${schema}".`,
        ),
      );
    }
    await db.query(
      "INSERT INTO tenants(id,name) VALUES($1,'Synthetic original fixture')",
      [tenant],
    );
    await db.query("SELECT set_config('vibe.actor',$1,false)", [actor]);
    historicalDocument = await original(true, {
      scan: { status: 'infected', source_sha256: 'retained-history' },
      extraction: 'retained',
    });
    await db.query(
      `INSERT INTO audit_events(id,tenant_id,actor,action,entity,entity_id,after)
      SELECT $1,$2,$3,'document.synthetic-history','document',id,to_jsonb(d) FROM documents d WHERE id=$4`,
      [randomUUID(), tenant, actor, historicalDocument],
    );
    const migration = await readFile(join(directory, MIGRATION), 'utf8');

    // Exercise rollback after earlier replacements have already executed. A
    // modified body at the last target must abort the entire additive change.
    const originalDefinition = (
      await db.query(
        `SELECT pg_get_functiondef(oid) AS definition FROM pg_proc WHERE pronamespace=$1::regnamespace AND proname='invoice_attachment_document_guard'`,
        [schema],
      )
    ).rows[0].definition as string;
    await db.query(
      originalDefinition.replace(
        'BEGIN\n',
        'BEGIN\n  -- Synthetic unexpected customization.\n',
      ),
    );
    const customized = await functions();
    await expect(db.query(migration)).rejects.toMatchObject({
      message:
        'antivirus_migration_unexpected_function_body: invoice_attachment_document_guard',
    });
    expect(await functions()).toEqual(customized);
    await db.query(originalDefinition);
    rejectedDrift = true;

    // Ensure a nondefault ACL is retained without creating roles or altering
    // public schema grants. Production capabilities remain operator-managed.
    await db.query(
      `REVOKE ALL ON FUNCTION "${schema}".booking_evidence_valid("${schema}".booking_evidence) FROM PUBLIC`,
    );
    const before = await snapshot();
    const beforeFunctions = await functions();
    expect(
      beforeFunctions
        .filter((f) => /quarantin|->'scan'/.test(f.source))
        .map((f) => f.name)
        .sort(),
    ).toEqual(changed);
    await db.query(migration);
    expect(await snapshot()).toEqual(before);
    const afterFunctions = await functions();
    expect(afterFunctions.map((f) => f.attributes)).toEqual(
      beforeFunctions.map((f) => f.attributes),
    );
    expect(
      afterFunctions
        .filter((f, index) => f.source !== beforeFunctions[index].source)
        .map((f) => f.name)
        .sort(),
    ).toEqual(changed);
    for (const [index, after] of afterFunctions.entries()) {
      if (changed.includes(after.name))
        expect(after.source.replace(/\s+/g, ' ').trim()).toBe(
          withoutAv(beforeFunctions[index].source),
        );
      else expect(after).toEqual(beforeFunctions[index]);
    }
    expect(
      afterFunctions.filter((f) => /quarantin|->'scan'/.test(f.source)),
    ).toEqual([]);
    preserved = true;
  }, 60000);

  afterAll(async () => {
    await db?.end();
    try {
      if (created) {
        await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
        expect(
          (await admin.query('SELECT to_regnamespace($1) AS name', [schema]))
            .rows,
        ).toEqual([{ name: null }]);
      }
    } finally {
      await admin?.end();
    }
  });

  async function original(quarantined = false, extracted: unknown = {}) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO documents(id,tenant_id,number,date,filename,path,content_sha256,bytes,quarantined,extracted_json)
      VALUES($1::uuid,$2,$1::text,'2026-01-03','fixture.txt','synthetic/original.txt',$3,$4,$5,$6)`,
      [id, tenant, sha, bytes.length, quarantined, JSON.stringify(extracted)],
    );
    return id;
  }

  async function evidence(
    document: string,
    options: {
      sha?: string;
      length?: number;
      base64?: string;
      reviewer?: string;
      kind?: string;
      link?: boolean;
    } = {},
  ) {
    const booking = randomUUID();
    await db.query(
      `INSERT INTO bookings(id,tenant_id,type,booking_date,amount,status)
      VALUES($1,$2,'bank','2026-01-03',10000,'draft')`,
      [booking, tenant],
    );
    if (options.link !== false)
      await db.query(
        'INSERT INTO booking_documents(tenant_id,booking_id,document_id) VALUES($1,$2,$3)',
        [tenant, booking, document],
      );
    return db.query(
      `INSERT INTO booking_evidence(id,tenant_id,booking_id,kind,document_id,document_sha256,document_bytes,content_base64,booking_snapshot,reviewed_by,reason)
      VALUES($1,$2,$3,$9,$4,$5,$6,$7,'{}',$8,'Synthetic evidence review') RETURNING booking_evidence_valid(booking_evidence) AS valid`,
      [
        randomUUID(),
        tenant,
        booking,
        document,
        options.sha ?? sha,
        options.length ?? bytes.length,
        options.base64 ?? bytes.toString('base64'),
        options.reviewer ?? actor,
        options.kind ?? 'original',
      ],
    );
  }

  it('preserves originals, retained metadata/history, other function bodies, OIDs, ACLs, configuration, triggers and constraints', async () => {
    expect(preserved).toBe(true);
    expect(
      (
        await db.query(
          'SELECT quarantined,extracted_json FROM documents WHERE id=$1',
          [historicalDocument],
        )
      ).rows,
    ).toEqual([
      {
        quarantined: true,
        extracted_json: {
          scan: { status: 'infected', source_sha256: 'retained-history' },
          extraction: 'retained',
        },
      },
    ]);
  });

  it('aborts and rolls back every replacement if any expected function body differs', () => {
    expect(rejectedDrift).toBe(true);
  });

  it('admits an original without scan metadata', async () => {
    expect((await evidence(await original())).rows).toEqual([{ valid: true }]);
  });

  it('does not use historical quarantine/failed-scan flags for business approval', async () => {
    expect(
      (
        await evidence(
          await original(true, {
            scan: { status: 'error', source_sha256: 'historical-sentinel' },
          }),
        )
      ).rows,
    ).toEqual([{ valid: true }]);
  });

  it.each([
    [{ sha: '0'.repeat(64) }, 'booking_evidence_original_invalid'],
    [{ length: bytes.length + 1 }, 'booking_evidence_original_invalid'],
    [
      { base64: Buffer.from('Corrupt synthetic bytes').toString('base64') },
      'booking_evidence_original_invalid',
    ],
    [
      { reviewer: 'different@synthetic.invalid' },
      'booking_evidence_actor_required',
    ],
    [{ kind: 'capture_review' }, 'booking_evidence_owner_required'],
    [{ link: false }, 'booking_evidence_link_required'],
  ] as const)('retains evidence validation %p', async (options, message) => {
    await expect(evidence(await original(), options)).rejects.toMatchObject({
      code: '23514',
      message,
    });
  });

  it('retains original path, tenant, immutable evidence/link and audit guards', async () => {
    const document = await original();
    await db.query("UPDATE documents SET path='' WHERE id=$1", [document]);
    await expect(evidence(document)).rejects.toMatchObject({
      code: '23514',
      message: 'booking_evidence_original_invalid',
    });
    await db.query(
      "UPDATE documents SET path='synthetic/original.txt' WHERE id=$1",
      [document],
    );
    await evidence(document);
    await expect(
      db.query('UPDATE documents SET content_sha256=$2 WHERE id=$1', [
        document,
        '0'.repeat(64),
      ]),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'booking_evidence_document_immutable',
    });
    await expect(
      db.query('DELETE FROM booking_documents WHERE document_id=$1', [
        document,
      ]),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'booking_evidence_link_immutable',
    });
    await expect(
      db.query('DELETE FROM booking_evidence WHERE document_id=$1', [document]),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'booking_evidence_immutable',
    });
    await expect(
      db.query("UPDATE audit_events SET actor='changed' WHERE entity_id=$1", [
        historicalDocument,
      ]),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'immutable_audit_events',
    });
    const foreignTenant = randomUUID();
    await db.query(
      "INSERT INTO tenants(id,name) VALUES($1,'Foreign synthetic fixture')",
      [foreignTenant],
    );
    const foreign = await original();
    await db.query('UPDATE documents SET tenant_id=$2 WHERE id=$1', [
      foreign,
      foreignTenant,
    ]);
    await expect(evidence(foreign)).rejects.toMatchObject({ code: '23503' });
  });

  async function invoice() {
    const id = randomUUID();
    await db.query(
      `INSERT INTO invoices(id,tenant_id,number,seller_snapshot,buyer_snapshot,issue_date)
      VALUES($1::uuid,$2,$1::text,'{}','{}','2026-01-03')`,
      [id, tenant],
    );
    return id;
  }

  async function attachment(
    id: string,
    document: string,
    hash = sha,
    length = bytes.length,
  ) {
    return db.query(
      `INSERT INTO invoice_attachments(tenant_id,invoice_id,document_id,position,filename,document_path,document_sha256,document_bytes,media_type)
      VALUES($1,$2,$3,1,'fixture.txt','synthetic/original.txt',$4,$5,'text/plain') RETURNING document_id`,
      [tenant, id, document, hash, length],
    );
  }

  it.each([false, true])(
    'admits attachments without scan proof, including legacy quarantine=%p, and freezes them',
    async (quarantined) => {
      const id = await invoice();
      const document = await original(quarantined);
      expect((await attachment(id, document)).rows).toEqual([
        { document_id: document },
      ]);
      // Draft -> cancelled exercises the actual finalization trigger while the
      // unchanged invoice-original guard permits cancellation without PDF data.
      await db.query("UPDATE invoices SET status='cancelled' WHERE id=$1", [
        id,
      ]);
      expect(
        (await db.query('SELECT status FROM invoices WHERE id=$1', [id])).rows,
      ).toEqual([{ status: 'cancelled' }]);
      await expect(
        db.query('DELETE FROM invoice_attachments WHERE invoice_id=$1', [id]),
      ).rejects.toMatchObject({
        code: '23514',
        message: 'invoice_attachments_locked',
      });
      await expect(
        db.query("UPDATE documents SET path='other' WHERE id=$1", [document]),
      ).rejects.toMatchObject({
        code: '23514',
        message: 'invoice_attachment_original_locked',
      });
    },
  );

  it('retains attachment hash/length and finalized-invoice original requirements', async () => {
    const id = await invoice();
    const document = await original();
    await expect(
      attachment(id, document, '0'.repeat(64)),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'invoice_attachment_original_invalid',
    });
    await expect(
      attachment(id, document, sha, bytes.length + 1),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'invoice_attachment_original_invalid',
    });
    await attachment(id, document);
    await expect(
      db.query("UPDATE invoices SET status='final' WHERE id=$1", [id]),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'invoice_original_missing_or_corrupt',
    });
  });

  it('admits filing evidence without scans and retains state, hash, length and immutability', async () => {
    const id = randomUUID();
    await db.query(
      `INSERT INTO filing_records(id,tenant_id,kind,period,method,version,reason,created_by,snapshot,snapshot_hash)
      VALUES($1,$2,'ustva','2026-01','soll',1,'Synthetic filing',$3,jsonb_build_object('period','2026-01','method','soll','snapshot_hash',$4::text,'source_rows','[]'::jsonb),$4)`,
      [id, tenant, actor, sha],
    );
    const document = await original(true);
    const event = (type: string, hash = sha, length = bytes.length) =>
      db.query(
        `INSERT INTO filing_events(id,tenant_id,filing_id,type,document_id,document_sha256,document_bytes,reference,note,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,'Synthetic reference','Synthetic note',$8) RETURNING type`,
        [randomUUID(), tenant, id, type, document, hash, length, actor],
      );
    await expect(event('accepted')).rejects.toMatchObject({
      code: '23514',
      message: 'filing_event_conflict',
    });
    await expect(event('submitted', '0'.repeat(64))).rejects.toMatchObject({
      code: '23514',
      message: 'filing_evidence_invalid',
    });
    await expect(
      event('submitted', sha, bytes.length + 1),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'filing_evidence_invalid',
    });
    expect((await event('submitted')).rows).toEqual([{ type: 'submitted' }]);
    expect((await event('accepted')).rows).toEqual([{ type: 'accepted' }]);
    await expect(event('rejected')).rejects.toMatchObject({
      code: '23514',
      message: 'filing_event_conflict',
    });
    await expect(
      db.query('DELETE FROM filing_events WHERE filing_id=$1', [id]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('admits FinTS sources without scans and retains source identity/scope/format/length', async () => {
    const connection = randomUUID(),
      bank = randomUUID(),
      link = randomUUID(),
      run = randomUUID();
    await db.query(
      "INSERT INTO bank_connections(id,tenant_id,name,bank_id,bank_url) VALUES($1,$2,'Synthetic','12030000','https://synthetic.invalid/fints')",
      [connection, tenant],
    );
    await db.query(
      "INSERT INTO bank_accounts(id,tenant_id,name,skr_account,is_cash) VALUES($1,$2,'Synthetic','',false)",
      [bank, tenant],
    );
    await db.query(
      "INSERT INTO bank_account_links(id,tenant_id,connection_id,bank_account_id,account_key,account_identity) VALUES($1,$2,$3,$4,'synthetic','synthetic')",
      [link, tenant, connection, bank],
    );
    await db.query(
      "INSERT INTO bank_sync_runs(id,tenant_id,connection_id,from_date,to_date) VALUES($1,$2,$3,'2026-01-01','2026-01-03')",
      [run, tenant, connection],
    );
    const document = await original(true);
    const source = (hash = sha, format = 'mt940', account = link) =>
      db.query(
        `INSERT INTO bank_sources(id,tenant_id,run_id,document_id,source_key,account_link_id,sha256,format)
      VALUES($1,$2,$3,$4,'synthetic',$5,$6,$7) RETURNING document_id`,
        [randomUUID(), tenant, run, document, account, hash, format],
      );
    await expect(source()).rejects.toMatchObject({
      code: '23514',
      message: 'bank_source_original_invalid',
    });
    await db.query(
      "UPDATE documents SET kind='bank_source',original_format='mt940' WHERE id=$1",
      [document],
    );
    await expect(source('0'.repeat(64))).rejects.toMatchObject({
      code: '23514',
      message: 'bank_source_original_invalid',
    });
    await expect(source(sha, 'camt')).rejects.toMatchObject({
      code: '23514',
      message: 'bank_source_original_invalid',
    });
    await expect(source(sha, 'mt940', randomUUID())).rejects.toMatchObject({
      code: '23514',
      message: 'bank_source_account_scope_invalid',
    });
    await db.query('UPDATE documents SET bytes=0 WHERE id=$1', [document]);
    await expect(source()).rejects.toMatchObject({
      code: '23514',
      message: 'bank_source_original_invalid',
    });
    await db.query('UPDATE documents SET bytes=$2 WHERE id=$1', [
      document,
      bytes.length,
    ]);
    expect((await source()).rows).toEqual([{ document_id: document }]);
    await expect(
      db.query('DELETE FROM bank_sources WHERE document_id=$1', [document]),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'bank_source_immutable',
    });
    await expect(
      db.query("UPDATE documents SET path='other' WHERE id=$1", [document]),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'bank_source_document_immutable',
    });
  });

  it('keeps closing original hash/length and parent FK without an AV gate', async () => {
    const document = await original(true);
    const insert = (hash = sha, length = bytes.length) =>
      db.query(
        `INSERT INTO closing_documents(tenant_id,closing_id,document_id,content_base64,content_sha256,bytes,metadata)
      VALUES($1,$2,$3,$4,$5,$6,'{}')`,
        [
          tenant,
          randomUUID(),
          document,
          bytes.toString('base64'),
          hash,
          length,
        ],
      );
    await expect(insert('0'.repeat(64))).rejects.toMatchObject({
      code: '23514',
      message: 'closing_evidence_invalid',
    });
    await expect(insert(sha, bytes.length + 1)).rejects.toMatchObject({
      code: '23514',
      message: 'closing_evidence_invalid',
    });
    // A correct original passes the changed trigger, but cannot bypass its FK.
    await expect(insert()).rejects.toMatchObject({ code: '23503' });
  });

  it('admits credit evidence without scans but still requires the exact credit ledger', async () => {
    const id = await invoice();
    const document = await original(true);
    const account = randomUUID();
    await db.query(
      "INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name) VALUES($1,$2,'04','1300','Synthetic pending account')",
      [account, tenant],
    );
    const correction = randomUUID();
    const write = (hash = sha) =>
      db.query(
        `INSERT INTO invoice_corrections(id,tenant_id,original_invoice_id,number,issue_date,reason,net_total,tax_total,gross_total,finalized_xml,finalized_pdf_b64,xml_sha256,pdf_sha256,legal_ground,document_id,document_sha256,vat_pending_account_id)
      VALUES($1::uuid,$2,$3,$1::text,'2026-01-03','Synthetic credit',10000,0,10000,$4,$5,$6,$6,'agreed_repayment',$7,$8,$9)`,
        [
          correction,
          tenant,
          id,
          bytes.toString(),
          bytes.toString('base64'),
          sha,
          document,
          hash,
          account,
        ],
      );
    await expect(write('0'.repeat(64))).rejects.toMatchObject({
      code: '23514',
      message: 'invalid_correction_evidence_or_account',
    });
    await db.query('BEGIN');
    try {
      await write();
      expect(
        (
          await db.query(
            'SELECT document_id FROM invoice_corrections WHERE id=$1',
            [correction],
          )
        ).rows,
      ).toEqual([{ document_id: document }]);
      await expect(
        db.query('SET CONSTRAINTS ALL IMMEDIATE'),
      ).rejects.toMatchObject({
        code: '23514',
        message: 'credit_ledger_required',
      });
    } finally {
      await db.query('ROLLBACK');
    }
    expect(
      (
        await db.query('SELECT id FROM invoice_corrections WHERE id=$1', [
          correction,
        ])
      ).rows,
    ).toEqual([]);
  });

  it('keeps refund source/date/bank validation after accepting original evidence without scans', async () => {
    const id = await invoice();
    const document = await original(true);
    const payment = randomUUID();
    await db.query(
      "INSERT INTO invoice_payments(id,tenant_id,invoice_id,amount,paid_at) VALUES($1,$2,$3,10000,'2026-01-03')",
      [payment, tenant, id],
    );
    const write = (hash = sha, source = payment, day = '2026-01-03') =>
      db.query(
        `INSERT INTO invoice_refunds(id,tenant_id,invoice_id,source_payment_id,kind,amount,refunded_at,bank_account_id,bank_coa_id,document_id,document_sha256,reference,reason,idempotency_key,allocations)
      VALUES($1,$2,$3,$4,'overpayment',10000,$5,$6,$7,$8,$9,'Synthetic refund','Synthetic refund evidence',$10,'[{}]')`,
        [
          randomUUID(),
          tenant,
          id,
          source,
          day,
          randomUUID(),
          randomUUID(),
          document,
          hash,
          randomUUID(),
        ],
      );
    await expect(write(sha, randomUUID())).rejects.toMatchObject({
      code: '23514',
      message: 'invalid_refund_source_or_date',
    });
    await expect(write(sha, payment, '2026-01-02')).rejects.toMatchObject({
      code: '23514',
      message: 'invalid_refund_source_or_date',
    });
    await expect(write('0'.repeat(64))).rejects.toMatchObject({
      code: '23514',
      message: 'refund_evidence_required',
    });
    await expect(write()).rejects.toMatchObject({
      code: '23514',
      message: 'invalid_refund_bank',
    });
  });

  it('keeps monthly owner/hash/length/finalized-invoice gates without demanding scan proof', async () => {
    const id = await invoice();
    const document = await original(true);
    const write = (hash = sha, content = bytes.toString('base64')) =>
      db.query(
        `INSERT INTO invoice_service_contracts(id,tenant_id,invoice_id,idempotency_key,request_hash,initial_state,account_ids,document_id,document_sha256,content_base64,reason,created_by)
      VALUES($1,$2,$3,$4,$5,'{}','{}',$6,$7,$8,'Synthetic monthly evidence',$9)`,
        [
          randomUUID(),
          tenant,
          id,
          randomUUID(),
          sha,
          document,
          hash,
          content,
          actor,
        ],
      );
    await expect(write()).rejects.toMatchObject({
      code: '23514',
      message: 'monthly_owner_required',
    });
    await db.query(
      `INSERT INTO "user"(id,tenant_id,name,email,role,created_at,updated_at) VALUES($1,$2,'Synthetic owner',$3,'owner',now(),now())`,
      [randomUUID(), tenant, actor],
    );
    await expect(write('0'.repeat(64))).rejects.toMatchObject({
      code: '23514',
      message: 'monthly_evidence_invalid',
    });
    await expect(
      write(sha, Buffer.from('Short').toString('base64')),
    ).rejects.toMatchObject({
      code: '23514',
      message: 'monthly_evidence_invalid',
    });
    // Correct original reaches the next retained business gate, not an AV
    // error. This boundary probe does not claim a full monthly lifecycle.
    await expect(write()).rejects.toMatchObject({
      code: '23514',
      message: 'monthly_finalized_invoice_required',
    });
  });
});
