import { randomUUID } from 'node:crypto';
import { highlightedPieces } from '../invoices/pdf.testing';
import { startApi } from './app.testing';
import { connect } from './client.testing';

const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);
const STATEMENT = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><GrpHdr><MsgId>1</MsgId><CreDtTm>2026-10-31T00:00:00</CreDtTm></GrpHdr><Stmt><Id>1</Id><Acct><Id><IBAN>DE89370400440532013000</IBAN></Id><Ccy>EUR</Ccy></Acct>
<Ntry><Amt Ccy="EUR">119.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>2026-10-05</Dt></BookgDt><ValDt><Dt>2026-10-05</Dt></ValDt><AcctSvcrRef>R1</AcctSvcrRef><NtryDtls><TxDtls><RltdPties><Cdtr><Pty><Nm>Beispiel Büromarkt GmbH</Nm></Pty></Cdtr></RltdPties><RmtInf><Ustrd>RE 4711 Papier</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
</Stmt></BkToCstmrStmt></Document>`);

/** The real API over HTTP with a real MCP client, in a test-own schema of the
 * dev database. Synthetic companies only. */
describe('MCP on PostgreSQL', () => {
  let api: Awaited<ReturnType<typeof startApi>>;
  beforeAll(async () => {
    api = await startApi();
  }, 60_000);
  afterAll(() => api?.close());

  const agent = async (
    company: Awaited<ReturnType<typeof api.company>>,
    ...scopes: ('read' | 'write' | 'admin')[]
  ) => connect(api.baseURL, await company.token(...scopes));

  it.each(['legacy', 'auto'] as const)(
    'offers the same separated tools to %s clients',
    async (mode) => {
      const company = await api.company();
      const mcp = await connect(api.baseURL, await company.token('read'), mode);
      const { tools } = await mcp.client.listTools();
      const hints = Object.fromEntries(
        tools.map(({ name, title, annotations }) => [
          name,
          [
            Boolean(title),
            annotations?.readOnlyHint,
            annotations?.destructiveHint ?? false,
          ],
        ]),
      );
      expect(hints).toEqual({
        overview: [true, true, false],
        search_functions: [true, true, false],
        describe_function: [true, true, false],
        read: [true, true, false],
        write: [true, false, false],
        commit: [true, false, true],
        upload_file: [true, false, false],
        download_file: [true, true, false],
      });
      expect(mcp.client.getInstructions()).toContain('check_first');
      const overview = await mcp.tool('overview');
      expect(overview.json).toMatchObject({
        connection: {
          role: 'owner',
          may: { read: true, write: false, admin: false },
        },
        tasks: { draft_count: 0 },
      });
      await mcp.close();
    },
  );

  it('takes a receipt from upload to the locked month', async () => {
    const mcp = await agent(await api.company(), 'read', 'write', 'admin');
    await mcp.write('company.save_profile', {
      valid_from: '2026-01-01',
      legal_form: 'freelancer',
      vat_status: 'regular',
    });
    const receipt = await mcp.upload({
      filename: 'rechnung.pdf',
      content_base64: PDF.toString('base64'),
      arguments: { date: '2026-10-04', counterparty: 'Beispiel Büromarkt' },
    });
    const statement = await mcp.upload({
      function: 'banking.import_file',
      filename: 'auszug.xml',
      content_base64: STATEMENT.toString('base64'),
      arguments: { account_name: 'Giro' },
    });
    await mcp.commit('banking.commit_import', {
      id: statement.id,
      version: statement.version,
      transaction_ids: statement.items.map(({ id }: { id: string }) => id),
    });
    const bank = (
      await mcp.read('bookings.bank_transactions', { allocation: 'unassigned' })
    ).items[0];
    const [expense] = await mcp.read('accounts.list', { search: '6815' });
    const booking = {
      bank_id: bank.id,
      coa_id: expense.id,
      counter_coa_id: bank.bank_coa_id,
      gross_amount_eur: '119.00',
      tax_category: 'domestic-purchase',
      tax_subcase: 'ordinary',
      tax_rate_status: 'known',
      tax_rate: '19',
      input_tax_deduction: 'deductible',
      document_id: receipt.id,
    };
    const check = await mcp.read('bookings.check_kontierung', booking);
    expect(check).toMatchObject({
      can_save: true,
      effect: { amount_eur: '100.00', tax_amount_eur: '19.00' },
    });
    const entry = await mcp.write('bookings.kontieren', {
      ...booking,
      expected_fingerprint: check.fingerprint,
    });

    const month = await mcp.read('periods.check_lock', { period: '2026-10' });
    expect(month).toMatchObject({ can_lock: true, ids: [entry.id] });
    await mcp.commit('periods.lock', {
      period: '2026-10',
      version: month.version,
      expected_fingerprint: month.fingerprint,
    });
    expect(await mcp.read('bookings.get', { id: entry.id })).toMatchObject({
      lifecycle: 'posted',
      amount_eur: '100.00',
    });
    // Posted entries stay: the API refuses, and the agent reads why.
    const change = await mcp.tool('write', {
      function: 'bookings.update',
      arguments: { id: entry.id, notes: 'anders' },
      request_id: randomUUID(),
    });
    expect(change.failed).toBe(true);
    expect(change.json.status).toBe(409);
    await mcp.close();
  });

  it('writes, issues and downloads an invoice', async () => {
    const company = await api.company();
    const mcp = await agent(company, 'read', 'write');
    const address = { kind: 'billing', zip: '10115', city: 'Berlin' };
    await mcp.write('contacts.create', {
      display_name: 'Beispiel Studio',
      entity_type: 'company',
      types: ['own'],
      email: 'studio@synthetic.invalid',
      phone: '+49 30 000000',
      addresses: [{ ...address, street: 'Musterweg 1', country: 'DE' }],
      company_details: {
        legal_name: 'Beispiel Studio',
        tax_number: '12/345/67890',
        iban: 'DE89370400440532013000',
      },
    });
    const customer = await mcp.write('contacts.create', {
      display_name: 'Kundin GmbH',
      entity_type: 'company',
      types: ['customer'],
      email: 'kundin@synthetic.invalid',
      addresses: [{ ...address, street: 'Hauptstraße 2', country: 'DE' }],
    });
    const draft = await mcp.write('invoices.create', {
      contact_id: customer.id,
      issue_date: '2026-11-10',
      delivery_date: '2026-11-09',
      payment_terms: { kind: 'relative', anchor: 'issue_date', days: 14 },
      items: [
        {
          name: 'Beratung',
          quantity: 2,
          unit: 'Stunde',
          net_price_eur: '100.00',
          tax_rate: 19,
        },
      ],
      notes: 'Bitte **neue IBAN** beachten',
      document_settings: { footer_text: '**Danke** für den Auftrag' },
    });
    expect(draft).toMatchObject({
      gross_total_eur: '238.00',
      required_field_issues: [],
    });
    const issued = await mcp.commit('invoices.finalize', {
      id: draft.id,
      format: 'pdf',
      business_case: 'domestic-standard',
      recipient_consent: true,
    });
    expect(issued.status).toBe('final');

    const pdf = await mcp.download('invoices.pdf', { id: draft.id });
    expect(pdf.json).toMatchObject({ media_type: 'application/pdf' });
    const file = await fetch(pdf.json.url);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toContain('attachment');
    const bytes = Buffer.from(await file.arrayBuffer());
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(bytes.length).toBe(pdf.json.bytes);
    expect(highlightedPieces(bytes)).toBe(2);

    const inline = await mcp.download('invoices.pdf', { id: draft.id }, true);
    expect(inline.content[1]).toMatchObject({
      type: 'resource',
      resource: { mimeType: 'application/pdf' },
    });

    // One changed character and the address is worthless.
    const { url } = pdf.json as { url: string };
    const forged = url.slice(0, -2) + (url.endsWith('AA') ? 'BB' : 'AA');
    expect((await fetch(forged)).status).toBe(401);
    // It dies with the token that made it.
    await api.db.pool.query(
      'UPDATE api_tokens SET revoked_at = now() WHERE tenant_id = $1',
      [company.tenantId],
    );
    expect((await fetch(url)).status).toBe(401);
    await expect(mcp.read('contacts.list')).rejects.toThrow();
    await mcp.close();
  });

  it('does a repeated request once', async () => {
    const mcp = await agent(await api.company(), 'read', 'write');
    // Categories have no idempotency key of their own.
    const id = randomUUID();
    const first = await mcp.write('categories.create', { name: 'Reise' }, id);
    const second = await mcp.write('categories.create', { name: 'Reise' }, id);
    expect(second).toEqual({ replayed: true, result: first });
    const other = await mcp.tool('write', {
      function: 'categories.create',
      arguments: { name: 'Büro' },
      request_id: id,
    });
    expect(other).toMatchObject({
      failed: true,
      json: { error: 'request_id_used' },
    });
    const together = randomUUID();
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        mcp.tool('write', {
          function: 'categories.create',
          arguments: { name: 'Gleichzeitig' },
          request_id: together,
        }),
      ),
    );
    expect(results.some(({ failed }) => !failed)).toBe(true);
    const names = JSON.stringify(await mcp.read('categories.list'));
    for (const name of ['Reise', 'Gleichzeitig'])
      expect(names.split(`"${name}"`).length - 1).toBe(1);
    expect(names).not.toContain('Büro');

    // A refused call frees its id for the corrected one.
    const again = randomUUID();
    const refused = await mcp.tool('write', {
      function: 'documents.create',
      arguments: { date: 'gestern' },
      request_id: again,
    });
    expect(refused.failed).toBe(true);
    await mcp.write('documents.create', { date: '2026-10-01' }, again);
    await mcp.close();
  });

  it('takes a file over an upload address, once', async () => {
    const mcp = await agent(await api.company(), 'read', 'write');
    const { upload_url } = await mcp.upload({
      filename: 'beleg.pdf',
      arguments: { date: '2026-10-01' },
    });
    const put = (body: Buffer) =>
      fetch(upload_url, { method: 'PUT', body: new Uint8Array(body) });
    const first = await put(PDF);
    expect(first.status).toBe(201);
    const document = (await first.json()) as { id: string };
    expect(await (await put(PDF)).json()).toMatchObject({ id: document.id });
    expect((await put(STATEMENT)).status).toBe(409);
    expect((await put(Buffer.alloc(12 * 1024 * 1024))).status).toBe(413);
    expect(await mcp.read('documents.get', { id: document.id })).toMatchObject({
      filename: 'beleg.pdf',
      bytes: PDF.length,
    });
    // An upload address is not a download address.
    expect(
      (await fetch(upload_url.replace('/uploads/', '/files/'))).status,
    ).toBe(401);
    await mcp.close();
  });

  it('stays within the rights of the token and its company', async () => {
    const company = await api.company();
    const writer = await agent(company, 'read', 'write');
    const contact = await writer.write('contacts.create', {
      display_name: 'Geheim GmbH',
      entity_type: 'company',
    });

    const reader = await agent(company, 'read');
    await reader.read('contacts.get', { id: contact.id });
    for (const [tool, args] of [
      ['write', { function: 'categories.create', arguments: { name: 'X' } }],
      [
        'commit',
        { function: 'contacts.delete', arguments: { id: contact.id } },
      ],
      ['upload_file', { filename: 'a.pdf', arguments: { date: '2026-10-01' } }],
    ] as const)
      expect(
        await reader.tool(tool, { ...args, request_id: randomUUID() }),
      ).toMatchObject({ failed: true, json: { error: 'insufficient_scope' } });
    // Locking a month needs admin.
    expect(
      await writer.tool('read', {
        function: 'periods.check_lock',
        arguments: { period: '2026-10' },
      }),
    ).toMatchObject({ failed: true, json: { error: 'insufficient_scope' } });

    const stranger = await agent(await api.company(), 'read', 'write', 'admin');
    expect(
      await stranger.tool('read', {
        function: 'contacts.get',
        arguments: { id: contact.id },
      }),
    ).toMatchObject({ failed: true, json: { status: 404 } });

    // The tool name is what a client asks its user about.
    expect(
      await writer.tool('write', {
        function: 'contacts.delete',
        arguments: { id: contact.id },
        request_id: randomUUID(),
      }),
    ).toMatchObject({ failed: true, json: { error: 'wrong_tool' } });
    await Promise.all([writer, reader, stranger].map((one) => one.close()));
  });

  it('accepts nothing but a valid bearer token', async () => {
    const send = (headers: Record<string, string>) =>
      fetch(`${api.baseURL}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: '{}',
      });
    const anonymous = await send({});
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('www-authenticate')).toContain(
      `resource_metadata="${api.baseURL}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(
      (await send({ Authorization: `Bearer va_${'0'.repeat(48)}` })).status,
    ).toBe(401);
    expect((await send({ Authorization: 'Bearer a.b.c' })).status).toBe(401);
  });
});
