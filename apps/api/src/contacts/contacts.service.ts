import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { currentTenant, tenantId } from '../common/tenant';
import {
  assertWorkflowRecordActive,
  readWorkflowRemoval,
  readWorkflowRemovals,
  workflowRemovalOf,
  removeWorkflowRecord,
  workflowRecordFilter,
} from '../common/workflow-removal';
import {
  loadInvoiceLogoOriginal,
  storeInvoiceLogo,
} from '../invoices/invoice-logo';
import type { DbExecutor } from '../common/audit';
import { contactMatches } from './contact-state';
import { assertKeyNotDeleted, idempotencyKeyUsed } from './idempotency-key';
import { fitInvoiceLogo } from './logo-fit';
import {
  masterdataWrite,
  masterdataHistory,
  type HistoryQuery,
} from '../common/masterdata-history';
import type {
  CompanyDetailsDto,
  CreateContactDto,
  PersonDetailsDto,
  UpdateContactDto,
} from './dto';

type WorkflowRemoval = Awaited<ReturnType<typeof readWorkflowRemoval>>;

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface SalesDb {
  execute(query: unknown): Promise<ExecResult>;
}

function salesDb(dbService: DatabaseService): SalesDb {
  return dbService.db;
}

export const CONTACT_TYPES = [
  'customer',
  'supplier',
  'own',
  'insurance',
  'other',
] as const;

export interface ContactAddressShape {
  id: string;
  kind: string;
  street: string;
  zip: string;
  city: string;
  country: string;
}

export interface ContactShape extends WorkflowRemoval {
  id: string;
  entity_type: string;
  display_name: string;
  abbreviation: string;
  email: string;
  phone: string;
  website: string;
  notes: string;
  created_at: string;
  updated_at: string;
  addresses: ContactAddressShape[];
  company_details: Record<string, unknown> | null;
  person_details: Record<string, unknown> | null;
  types: string[];
  roles: string[];
}

interface ContactRow {
  id: string;
  entity_type: string;
  display_name: string;
  abbreviation: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  notes: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface AddressRow {
  id: string;
  contact_id: string;
  kind: string | null;
  street: string | null;
  zip: string | null;
  city: string | null;
  country: string | null;
}

const str = (v: string | null | undefined, fallback = ''): string =>
  v === null || v === undefined ? fallback : String(v);
const iso = (v: Date | string): string =>
  v instanceof Date ? v.toISOString() : String(v);

/** updated_at comes back as the Postgres text (microseconds); a client may
 * also send it as a JS ISO string. Both name the same instant. */
function sameInstant(a: string, b: string): boolean {
  if (a === b) return true;
  const x = Date.parse(a);
  return Number.isFinite(x) && x === Date.parse(b);
}

function assertTypes(types: string[] | undefined): void {
  if (!types) return;
  for (const t of types) {
    if (!(CONTACT_TYPES as readonly string[]).includes(t)) {
      throw new BadRequestException({ error: 'bad_request' });
    }
  }
}

/**
 * Contacts CRUD über das 3NF-Schema aus src/db/sales.ts
 * (contacts + contact_addresses + company/person_details +
 * contact_type_links + person_roles). Adressen als Nested-Write,
 * Details/Links/Rollen eingebettet im Read.
 */
@Injectable()
export class ContactsService {
  constructor(private readonly databaseService: DatabaseService) {}

  history(id: string, query: HistoryQuery = {}) {
    return masterdataHistory(this.db, 'contacts', id, query);
  }

  private get db(): SalesDb {
    return salesDb(this.databaseService);
  }

  async list(query: {
    type?: string;
    search?: string;
    page?: string | number;
    limit?: string | number;
    archived?: string;
  }): Promise<ContactShape[]> {
    const page = Math.max(1, parseInt(String(query.page ?? 1), 10) || 1);
    const limit = Math.min(
      100,
      Math.max(1, parseInt(String(query.limit ?? 50), 10) || 50),
    );
    const offset = (page - 1) * limit;
    const search = (query.search ?? '').trim();
    const type = (query.type ?? '').trim();

    if (type && !(CONTACT_TYPES as readonly string[]).includes(type)) {
      throw new BadRequestException({ error: 'bad_request' });
    }

    const conditions: SQL[] = [
      sql`contacts.tenant_id = ${tenantId()}`,
      workflowRecordFilter(
        'contact',
        sql`contacts.id`,
        query.archived === 'true',
      ),
    ];
    if (type) {
      conditions.push(
        sql`exists (select 1 from contact_type_links ctl where ctl.contact_id = contacts.id and ctl.type = ${type} and ctl.tenant_id = ${tenantId()})`,
      );
    }
    if (search) {
      const like = `%${search}%`;
      conditions.push(
        sql`(contacts.display_name ilike ${like} or contacts.email ilike ${like} or contacts.abbreviation ilike ${like})`,
      );
    }
    const where =
      conditions.length > 0
        ? sql`where ${sql.join(conditions, sql` and `)}`
        : sql``;
    const result = await this.db.execute(
      sql`select * from contacts ${where} order by display_name asc, id asc limit ${limit} offset ${offset}`,
    );
    const rows = result.rows as ContactRow[];
    return this.withEmbedded(rows);
  }

  async get(id: string, exec: DbExecutor = this.db): Promise<ContactShape> {
    const result = await exec.execute(
      sql`select * from contacts where id = ${id} and tenant_id = ${tenantId()}`,
    );
    const rows = result.rows as ContactRow[];
    if (rows.length === 0) throw new NotFoundException({ error: 'not_found' });
    const embedded = await this.withEmbedded(rows, exec);
    const first = embedded[0];
    if (!first) throw new NotFoundException({ error: 'not_found' });
    return first;
  }

  async create(
    dto: CreateContactDto,
  ): Promise<ContactShape & { replayed: boolean }> {
    return masterdataWrite(this.databaseService, (exec) =>
      this.createIn(exec, dto),
    );
  }

  /** The caller holds the tenant lock (masterdataWrite). */
  async createIn(
    exec: DbExecutor,
    dto: CreateContactDto,
  ): Promise<ContactShape & { replayed: boolean }> {
    this.assertLogoAssignment(dto.company_details?.logo_path);
    // Checked under the tenant lock, before any other rule: a retry of a
    // landed create returns that contact instead of creating or rejecting.
    if (dto.idempotency_key) {
      const prior = await exec.execute(
        sql`select id from contacts where tenant_id = ${tenantId()} and idempotency_key = ${dto.idempotency_key}`,
      );
      const priorId = (prior.rows as { id: string }[])[0]?.id;
      // A permanently deleted contact keeps its key only in the audit trail.
      if (!priorId)
        await assertKeyNotDeleted(exec, 'contact', dto.idempotency_key);
      if (priorId) {
        const saved = await this.get(priorId, exec);
        // The contact of this key was removed since: never hand it back as
        // created, and never create a second one under the same key.
        if (saved.archived) throw idempotencyKeyUsed('contact', priorId);
        if (!contactMatches(dto, saved))
          throw new ConflictException({
            error: 'idempotency_conflict',
            id: priorId,
            message:
              'Mit diesem Schlüssel wurde schon ein Kontakt mit anderen Angaben angelegt.',
          });
        return { ...saved, replayed: true };
      }
    }
    const entityType = dto.entity_type ?? 'company';
    if (!['company', 'person'].includes(entityType)) {
      throw new BadRequestException({ error: 'bad_request' });
    }
    assertTypes(dto.types);
    if (dto.types?.includes('own')) await this.assertNoOtherOwn(exec);
    const id = randomUUID();
    await exec.execute(
      sql`insert into contacts (id, tenant_id, entity_type, display_name, abbreviation, email, phone, website, notes, idempotency_key)
      values (${id}, ${tenantId()}, ${entityType}, ${dto.display_name}, ${dto.abbreviation ?? ''}, ${dto.email ?? ''}, ${dto.phone ?? ''}, ${dto.website ?? ''}, ${dto.notes ?? ''}, ${dto.idempotency_key ?? null})`,
    );
    await this.replaceAddresses(id, dto.addresses, exec);
    await this.upsertDetails(
      id,
      entityType,
      dto.company_details,
      dto.person_details,
      exec,
    );
    await this.replaceLinks(id, dto.types ?? [], exec);
    await this.replaceRoles(id, dto.roles ?? [], exec);
    return { ...(await this.get(id, exec)), replayed: false };
  }

  async update(
    id: string,
    dto: UpdateContactDto,
  ): Promise<ContactShape & { replayed: boolean }> {
    return masterdataWrite(this.databaseService, (exec) =>
      this.updateIn(exec, id, dto),
    );
  }

  /** The caller holds the tenant lock (masterdataWrite). */
  async updateIn(
    exec: DbExecutor,
    id: string,
    dto: UpdateContactDto,
  ): Promise<ContactShape & { replayed: boolean }> {
    await assertWorkflowRecordActive(exec, 'contact', id);
    const current = await this.get(id, exec);
    if (
      dto.expected_updated_at !== undefined &&
      !sameInstant(dto.expected_updated_at, current.updated_at)
    ) {
      // The stored state already is the requested one: a retry of this write.
      if (contactMatches(dto, current, current))
        return { ...current, replayed: true };
      throw new ConflictException({
        error: 'stale_record',
        updated_at: current.updated_at,
        message:
          'Der Kontakt wurde inzwischen geändert. Lade ihn neu und speichere dann erneut.',
      });
    }
    this.assertLogoAssignment(
      dto.company_details?.logo_path,
      current.company_details?.logo_path,
    );
    const entityType = dto.entity_type ?? current.entity_type;
    if (!['company', 'person'].includes(entityType)) {
      throw new BadRequestException({ error: 'bad_request' });
    }
    assertTypes(dto.types);
    if (dto.types?.includes('own') && !current.types.includes('own'))
      await this.assertNoOtherOwn(exec, id);
    await exec.execute(
      sql`update contacts set entity_type = ${entityType},
      display_name = ${dto.display_name ?? current.display_name},
      abbreviation = ${dto.abbreviation ?? current.abbreviation},
      email = ${dto.email ?? current.email}, phone = ${dto.phone ?? current.phone},
      website = ${dto.website ?? current.website}, notes = ${dto.notes ?? current.notes},
      updated_at = now() where id = ${id} and tenant_id = ${tenantId()}`,
    );
    if (dto.addresses !== undefined) {
      await exec.execute(
        sql`delete from contact_addresses where contact_id = ${id} and tenant_id = ${tenantId()}`,
      );
      await this.replaceAddresses(id, dto.addresses, exec);
    }
    if (dto.company_details !== undefined || dto.person_details !== undefined) {
      await exec.execute(
        sql`delete from company_details where contact_id = ${id} and tenant_id = ${tenantId()}`,
      );
      await exec.execute(
        sql`delete from person_details where contact_id = ${id} and tenant_id = ${tenantId()}`,
      );
      await this.upsertDetails(
        id,
        entityType,
        dto.company_details === undefined
          ? undefined
          : {
              ...dto.company_details,
              logo_path:
                dto.company_details.logo_path ??
                (typeof current.company_details?.logo_path === 'string'
                  ? current.company_details.logo_path
                  : ''),
            },
        dto.person_details,
        exec,
      );
    }
    if (dto.types !== undefined) await this.replaceLinks(id, dto.types, exec);
    if (dto.roles !== undefined) await this.replaceRoles(id, dto.roles, exec);
    return { ...(await this.get(id, exec)), replayed: false };
  }

  async remove(id: string) {
    return masterdataWrite(this.databaseService, (exec) =>
      removeWorkflowRecord(exec, 'contact', id, currentTenant().email),
    );
  }

  /** The own company invoices take as sender: the oldest active one. */
  async ownCompany(exec: DbExecutor): Promise<ContactShape | null> {
    const res = await exec.execute(
      sql`select c.id from contacts c
        join contact_type_links l on l.contact_id = c.id and l.type = 'own' and l.tenant_id = c.tenant_id
        where c.tenant_id = ${tenantId()} and ${workflowRecordFilter('contact', sql`c.id`)}
        order by c.created_at, c.id limit 1`,
    );
    const id = (res.rows as { id: string }[])[0]?.id;
    return id ? this.get(id, exec) : null;
  }

  /** One company profile per tenant. Legacy duplicates stay readable and
   * editable; only a new or newly marked own company is rejected. Runs inside
   * masterdataWrite, which holds the tenant lock. */
  private async assertNoOtherOwn(exec: DbExecutor, exceptId?: string) {
    const res = await exec.execute(
      sql`select c.id from contacts c
        join contact_type_links l on l.contact_id = c.id and l.type = 'own' and l.tenant_id = ${tenantId()}
        where c.tenant_id = ${tenantId()} and ${workflowRecordFilter('contact', sql`c.id`)}
        ${exceptId ? sql`and c.id <> ${exceptId}` : sql``} limit 1`,
    );
    if (res.rows.length > 0) {
      throw new ConflictException({
        error: 'own_company_exists',
        message:
          'Es gibt schon ein Firmenprofil. Ein Unternehmen hat genau eins; bearbeite das vorhandene unter Einstellungen > Unternehmen.',
      });
    }
  }

  /** Stored references are assigned only by the checked upload route. Legacy
   * relative asset names remain inert for compatibility with existing clients. */
  private assertLogoAssignment(next: string | undefined, current?: unknown) {
    if (
      next !== undefined &&
      next !== current &&
      /^(?:invoice-logo:|[a-z][a-z0-9+.-]*:|[/\\])/i.test(next)
    ) {
      throw new BadRequestException({ error: 'logo_upload_required' });
    }
  }

  /** logo_resized: the stored PNG is a scaled-down copy of the upload. */
  async uploadLogo(
    id: string,
    file?: Express.Multer.File,
  ): Promise<ContactShape & { logo_resized: boolean }> {
    await assertWorkflowRecordActive(this.db, 'contact', id);
    const current = await this.get(id);
    if (current.entity_type !== 'company' || !current.types.includes('own'))
      throw new BadRequestException({ error: 'logo_own_company_required' });
    if (!file) throw new BadRequestException({ error: 'logo_file_required' });
    // Authorize before writing; storage verifies the newly written bytes. No
    // business-number allocation and no deletion of historical image versions.
    // Oversized PNGs are scaled down to the invoice logo limits first.
    // Scaling runs off the event loop, one upload at a time (logo-fit.ts).
    const fitted = await fitInvoiceLogo(file.buffer, file.mimetype);
    const ref = await storeInvoiceLogo(fitted.bytes, fitted.mime);
    return masterdataWrite(this.databaseService, async (exec) => {
      await assertWorkflowRecordActive(exec, 'contact', id);
      const fresh = await this.get(id, exec);
      if (fresh.entity_type !== 'company' || !fresh.types.includes('own'))
        throw new BadRequestException({ error: 'logo_own_company_required' });
      await exec.execute(
        sql`insert into company_details(contact_id,tenant_id,logo_path) values(${id},${tenantId()},${ref}) on conflict(contact_id) do update set logo_path=excluded.logo_path where company_details.tenant_id=${tenantId()}`,
      );
      await exec.execute(
        sql`update contacts set updated_at=now() where id=${id} and tenant_id=${tenantId()}`,
      );
      return {
        ...(await this.get(id, exec)),
        logo_resized: fitted.bytes !== file.buffer,
      };
    });
  }

  async logo(id: string) {
    const contact = await this.get(id);
    const original = await loadInvoiceLogoOriginal(
      contact.company_details ?? {},
    );
    if (!original) throw new NotFoundException({ error: 'logo_not_found' });
    return original;
  }

  // -- internals ----------------------------------------------------------

  private async withEmbedded(
    rows: ContactRow[],
    exec: DbExecutor = this.db,
  ): Promise<ContactShape[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [removals, addrRes, compRes, persRes, linkRes, roleRes] =
      await Promise.all([
        readWorkflowRemovals(exec, 'contact', ids),
        exec.execute(
          sql`select * from contact_addresses where contact_id IN (${sql.join(
            ids.map((v) => sql`${v}::uuid`),
            sql`, `,
          )}) and tenant_id = ${tenantId()}`,
        ),
        exec.execute(
          sql`select * from company_details where contact_id IN (${sql.join(
            ids.map((v) => sql`${v}::uuid`),
            sql`, `,
          )}) and tenant_id = ${tenantId()}`,
        ),
        exec.execute(
          sql`select * from person_details where contact_id IN (${sql.join(
            ids.map((v) => sql`${v}::uuid`),
            sql`, `,
          )}) and tenant_id = ${tenantId()}`,
        ),
        exec.execute(
          sql`select contact_id, type from contact_type_links where contact_id IN (${sql.join(
            ids.map((v) => sql`${v}::uuid`),
            sql`, `,
          )}) and tenant_id = ${tenantId()}`,
        ),
        exec.execute(
          sql`select contact_id, role from person_roles where contact_id IN (${sql.join(
            ids.map((v) => sql`${v}::uuid`),
            sql`, `,
          )}) and tenant_id = ${tenantId()}`,
        ),
      ]);
    const addrs = addrRes.rows as AddressRow[];
    const comps = compRes.rows as Record<string, unknown>[];
    const perss = persRes.rows as Record<string, unknown>[];
    const links = linkRes.rows as { contact_id: string; type: string }[];
    const roles = roleRes.rows as { contact_id: string; role: string }[];
    return rows.map((r) => ({
      ...workflowRemovalOf(removals, r.id),
      id: r.id,
      entity_type: r.entity_type,
      display_name: r.display_name,
      abbreviation: str(r.abbreviation),
      email: str(r.email),
      phone: str(r.phone),
      website: str(r.website),
      notes: str(r.notes),
      created_at: iso(r.created_at),
      updated_at: iso(r.updated_at),
      addresses: addrs
        .filter((a) => a.contact_id === r.id)
        .map((a) => ({
          id: a.id,
          kind: str(a.kind, 'other'),
          street: str(a.street),
          zip: str(a.zip),
          city: str(a.city),
          country: str(a.country, 'DE'),
        })),
      company_details:
        comps.find((c) => String(c['contact_id']) === r.id) ?? null,
      person_details:
        perss.find((p) => String(p['contact_id']) === r.id) ?? null,
      types: links.filter((l) => l.contact_id === r.id).map((l) => l.type),
      roles: roles.filter((x) => x.contact_id === r.id).map((x) => x.role),
    }));
  }

  private async replaceAddresses(
    contactId: string,
    addresses: CreateContactDto['addresses'],
    exec: DbExecutor = this.db,
  ): Promise<void> {
    for (const a of addresses ?? []) {
      await exec.execute(
        sql`insert into contact_addresses (id, tenant_id, contact_id, kind, street, zip, city, country)
          values (${a.id ?? randomUUID()}, ${tenantId()}, ${contactId}, ${a.kind ?? 'other'},
            ${a.street ?? ''}, ${a.zip ?? ''}, ${a.city ?? ''}, ${a.country ?? 'DE'})`,
      );
    }
  }

  private async upsertDetails(
    contactId: string,
    entityType: string,
    company?: CompanyDetailsDto,
    person?: PersonDetailsDto,
    exec: DbExecutor = this.db,
  ): Promise<void> {
    if (entityType === 'company' && company) {
      await exec.execute(
        sql`insert into company_details (contact_id, tenant_id, legal_name, tax_id, tax_number, commercial_register, managing_director, registered_office, logo_path, iban, bic)
          values (${contactId}, ${tenantId()}, ${company.legal_name ?? ''}, ${company.tax_id ?? ''},
            ${company.tax_number ?? ''}, ${company.commercial_register ?? ''},
            ${company.managing_director ?? ''}, ${company.registered_office ?? ''}, ${company.logo_path ?? ''},
            ${company.iban ?? ''}, ${company.bic ?? ''})
          on conflict (contact_id) do update set legal_name = excluded.legal_name,
            tax_id = excluded.tax_id, tax_number = excluded.tax_number,
            commercial_register = excluded.commercial_register,
            managing_director = excluded.managing_director, registered_office = excluded.registered_office,
            logo_path = excluded.logo_path,
            iban = excluded.iban, bic = excluded.bic`,
      );
    }
    if (entityType === 'person' && person) {
      await exec.execute(
        sql`insert into person_details (contact_id, tenant_id, first_name, last_name, birth_date, position)
          values (${contactId}, ${tenantId()}, ${person.first_name ?? ''}, ${person.last_name ?? ''},
            ${person.birth_date ?? null}, ${person.position ?? ''})
          on conflict (contact_id) do update set first_name = excluded.first_name,
            last_name = excluded.last_name, birth_date = excluded.birth_date,
            position = excluded.position`,
      );
    }
  }

  private async replaceLinks(
    contactId: string,
    types: string[],
    exec: DbExecutor = this.db,
  ): Promise<void> {
    await exec.execute(
      sql`delete from contact_type_links where contact_id = ${contactId} and tenant_id = ${tenantId()}`,
    );
    for (const t of types) {
      await exec.execute(
        sql`insert into contact_type_links (contact_id, tenant_id, type) values (${contactId}, ${tenantId()}, ${t})
          on conflict do nothing`,
      );
    }
  }

  private async replaceRoles(
    contactId: string,
    roles: string[],
    exec: DbExecutor = this.db,
  ): Promise<void> {
    await exec.execute(
      sql`delete from person_roles where contact_id = ${contactId} and tenant_id = ${tenantId()}`,
    );
    for (const role of roles) {
      await exec.execute(
        sql`insert into person_roles (contact_id, tenant_id, role) values (${contactId}, ${tenantId()}, ${role})
          on conflict do nothing`,
      );
    }
  }
}
