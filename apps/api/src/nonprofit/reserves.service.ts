import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { type DbExecutor, writeAudit } from '../common/audit';
import { masterdataWrite } from '../common/masterdata-history';
import { currentTenant, tenantId } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { findLegalForm } from '../legal-forms/catalogue';
import type { CompanyProfile } from '../legal-forms/legal-forms.service';
import { profileAt } from '../legal-forms/profile';
import { formatDe, fromMinor, toMinor } from '../money';
import type { CreateReserveDto, ReleaseReserveDto } from './dto';
import {
  freeReserve,
  RESERVE_KINDS,
  type ReserveKind,
  sphereTotals,
  useOfFunds,
} from './rules';
import { isAssignable, SpheresService } from './spheres.service';

interface ReserveRow {
  id: string;
  year: number;
  kind: ReserveKind;
  purpose: string;
  amount: number;
  planned_until: number | null;
  release_of: string | null;
  note: string;
  basis: Record<string, unknown>;
  created_by: string;
  created_at: string;
}

/** Reserves under § 62 AO as a separate record beside the ledger (AEAO zu
 * § 62 Nr. 14) and the proof of timely use of funds (§ 55 Abs. 1 Nr. 5 AO). */
@Injectable()
export class ReservesService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly spheres: SpheresService,
  ) {}

  private async rows(exec: DbExecutor): Promise<ReserveRow[]> {
    const res = await exec.execute(
      sql`select id, year, kind, purpose, amount, planned_until, release_of, note, basis, created_by, created_at
        from charitable_reserves where tenant_id = ${tenantId()}
        order by year, created_at, id`,
    );
    return (res.rows as ReserveRow[]).map((r) => ({
      ...r,
      amount: Number(r.amount),
      created_at: new Date(r.created_at).toISOString(),
    }));
  }

  /** Both calculations from the first year with data up to `year`. */
  private async calculate(
    exec: DbExecutor,
    profiles: CompanyProfile[],
    rows: ReserveRow[],
    year: number,
  ) {
    const first = await exec.execute(
      sql`select min(booking_date)::text as day from bookings
        where tenant_id = ${tenantId()} and type = 'entry'`,
    );
    const day = (first.rows[0] as { day: string | null }).day;
    const start = Math.min(
      year,
      day ? this.yearOf(profiles, day) : year,
      ...rows.filter((r) => !r.basis.opening).map((r) => r.year),
    );
    const years = [];
    for (let y = start; y <= year; y++) {
      const range = this.spheres.range(profiles, y);
      const { facts } = await this.spheres.facts(profiles, range, exec);
      const own = rows.filter((r) => r.year === y);
      const formed = own.filter((r) => !r.release_of && !r.basis.opening);
      const sum = (list: ReserveRow[]) =>
        list.reduce((n, r) => n + r.amount, 0);
      years.push({
        year: y,
        totals: sphereTotals(facts.filter(isAssignable)),
        unassigned: facts.filter((f) => isAssignable(f) && !f.sphere).length,
        free: sum(formed.filter((r) => r.kind === 'free')),
        shareholding: sum(formed.filter((r) => r.kind === 'shareholding')),
        reserved: sum(formed),
        released: sum(own.filter((r) => r.release_of)),
      });
    }
    return {
      years,
      free: freeReserve(years),
      funds: useOfFunds(years),
      unassigned: years.reduce((n, y) => n + y.unassigned, 0),
    };
  }

  private yearOf(profiles: CompanyProfile[], day: string): number {
    const y = Number(day.slice(0, 4));
    return this.spheres.range(profiles, y).to < day ? y + 1 : y;
  }

  async overview(year?: number, exec: DbExecutor = this.databaseService.db) {
    const profiles = await this.spheres.charitableProfiles(exec);
    const range = this.spheres.range(profiles, year);
    const rows = await this.rows(exec);
    const calc = await this.calculate(exec, profiles, rows, range.year);
    const free = calc.free[calc.free.length - 1];
    const upTo = rows.filter((r) => r.year <= range.year);
    const reserves = upTo
      .filter((r) => !r.release_of)
      .map((r) => {
        const releases = upTo.filter((x) => x.release_of === r.id);
        const left = r.amount - releases.reduce((sum, x) => sum + x.amount, 0);
        return {
          id: r.id,
          year: r.year,
          kind: r.kind,
          purpose: r.purpose,
          amount: fromMinor(r.amount),
          left: fromMinor(left),
          planned_until: r.planned_until,
          /** The plan is over but money is still reserved. */
          due:
            left > 0 &&
            r.planned_until !== null &&
            r.planned_until < range.year,
          opening: r.basis.opening === true,
          note: r.note,
          created_by: r.created_by,
          created_at: r.created_at,
          releases: releases.map((x) => ({
            id: x.id,
            year: x.year,
            amount: fromMinor(x.amount),
            note: x.note,
          })),
        };
      });
    return {
      ...range,
      kinds: this.kinds(profiles, range.year),
      reserves,
      total: reserves.reduce((sum, r) => sum + r.left, 0),
      unassigned_count: calc.unassigned,
      /** First year with open assignments; earlier years feed this one. */
      unassigned_year:
        calc.years.find((entry) => entry.unassigned > 0)?.year ?? null,
      calculated_from: calc.years[0].year,
      free_reserve: {
        ...free,
        asset_surplus: fromMinor(free.asset_surplus),
        other_funds: fromMinor(free.other_funds),
        own: fromMinor(free.own),
        overhang_before: fromMinor(free.overhang_before),
        overhang_after: fromMinor(free.overhang_after),
        carried: free.carried.map((c) => ({
          year: c.year,
          amount: fromMinor(c.amount),
        })),
        maximum: fromMinor(free.maximum),
        used: fromMinor(free.used),
        available: fromMinor(free.available),
        exceeded: fromMinor(free.exceeded),
      },
      use_of_funds: calc.funds.map((f) => ({
        year: f.year,
        inflow: fromMinor(f.inflow),
        released: fromMinor(f.released),
        reserved: fromMinor(f.reserved),
        spent: fromMinor(f.spent),
        advance: fromMinor(f.advance),
        exempt: f.exempt,
        open_total: fromMinor(f.open_total),
        open: f.open.map((o) => ({ ...o, amount: fromMinor(o.amount) })),
      })),
    };
  }

  /** Kinds this body may form in a year. */
  private kinds(profiles: CompanyProfile[], year: number) {
    const range = this.spheres.range(profiles, year);
    const form = findLegalForm(
      (profileAt(profiles, range.to) ?? profiles[0]).legal_form,
    );
    const founded = profiles.map((p) => p.founded_on).find(Boolean);
    return RESERVE_KINDS.filter(
      (k) =>
        k.key !== 'foundation' ||
        // Year of establishment and the three calendar years after it.
        (form?.capital === 'foundation' &&
          !!founded &&
          year <= Number(founded.slice(0, 4)) + 3),
    );
  }

  async create(dto: CreateReserveDto) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const profiles = await this.spheres.charitableProfiles(tx);
      const kind = this.kinds(profiles, dto.year).find(
        (k) => k.key === dto.kind,
      );
      if (!kind)
        throw new BadRequestException({
          error: 'reserve_kind_not_allowed',
          message:
            'Diese Rücklage gibt es nur für Stiftungen im Gründungsjahr und in den drei Jahren danach (§ 62 Abs. 4 AO).',
        });
      const needsPurpose = ['project', 'replacement', 'shareholding', 'assets'];
      if (needsPurpose.includes(dto.kind) && !dto.purpose)
        throw new BadRequestException({
          error: 'reserve_purpose_required',
          message: 'Schreib dazu, wofür das Geld gedacht ist.',
        });
      if (dto.kind === 'project' && !dto.planned_until)
        throw new BadRequestException({
          error: 'reserve_plan_required',
          message: 'Bis zu welchem Jahr soll das Vorhaben fertig sein?',
        });
      if (dto.planned_until && dto.planned_until < dto.year)
        throw new BadRequestException({
          error: 'reserve_plan_before_year',
          message: 'Das geplante Jahr liegt vor dem Jahr der Rücklage.',
        });
      const amount = toMinor(dto.amount);
      let basis: Record<string, unknown> = { rule: kind.basis };
      if (dto.opening) basis = { ...basis, opening: true };
      else if (dto.kind === 'free') {
        const rows = await this.rows(tx);
        const later = Math.max(dto.year, ...rows.map((r) => r.year));
        const draft: ReserveRow = {
          id: '',
          year: dto.year,
          kind: 'free',
          purpose: '',
          amount,
          planned_until: null,
          release_of: null,
          note: '',
          basis: {},
          created_by: '',
          created_at: '',
        };
        const before = (
          await this.calculate(tx, profiles, rows, dto.year)
        ).free.at(-1)!;
        // A later year may already rely on the amount carried forward.
        const after = (
          await this.calculate(tx, profiles, [...rows, draft], later)
        ).free.filter((y) => y.year >= dto.year);
        if (after.some((y) => y.exceeded > 0))
          throw new ConflictException({
            error: 'free_reserve_limit',
            message: `Für ${dto.year} sind höchstens ${formatDe(before.available)} € möglich (§ 62 Abs. 1 Nr. 3 AO).`,
            available: fromMinor(before.available),
          });
        basis = { ...basis, calculation: before };
      } else if (dto.kind === 'foundation') {
        const { years } = await this.calculate(
          tx,
          profiles,
          await this.rows(tx),
          dto.year,
        );
        const totals = years.at(-1)!.totals;
        const used = (await this.rows(tx))
          .filter((r) => r.kind === 'foundation' && r.year === dto.year)
          .reduce((n, r) => n + (r.release_of ? 0 : r.amount), 0);
        const available =
          // AEAO zu § 62 Abs. 4: what remains after setting off the results.
          Math.max(
            0,
            totals.assets.surplus +
              totals.purpose.surplus +
              totals.business.surplus,
          ) - used;
        if (amount > available)
          throw new ConflictException({
            error: 'foundation_reserve_limit',
            message: `Für ${dto.year} sind höchstens ${formatDe(Math.max(0, available))} € möglich (§ 62 Abs. 4 AO).`,
            available: fromMinor(Math.max(0, available)),
          });
      }
      const id = randomUUID();
      await this.insert(tx, {
        id,
        year: dto.year,
        kind: dto.kind,
        purpose: dto.purpose ?? '',
        amount,
        planned_until: dto.planned_until ?? null,
        release_of: null,
        note: dto.note ?? '',
        basis,
      });
      return { ok: true, id };
    });
  }

  async release(id: string, dto: ReleaseReserveDto) {
    return masterdataWrite(this.databaseService, async (tx) => {
      await this.spheres.charitableProfiles(tx);
      const rows = await this.rows(tx);
      const reserve = rows.find((r) => r.id === id && !r.release_of);
      if (!reserve) throw new NotFoundException({ error: 'not_found' });
      const left =
        reserve.amount -
        rows
          .filter((r) => r.release_of === id)
          .reduce((sum, r) => sum + r.amount, 0);
      const amount = dto.amount === undefined ? left : toMinor(dto.amount);
      if (dto.year < reserve.year)
        throw new BadRequestException({
          error: 'release_before_reserve',
          message: `Die Rücklage gibt es erst seit ${reserve.year}.`,
        });
      if (amount <= 0 || amount > left)
        throw new ConflictException({
          error: 'release_exceeds_reserve',
          message: `In der Rücklage sind noch ${formatDe(left)} €.`,
        });
      const releaseId = randomUUID();
      await this.insert(tx, {
        id: releaseId,
        year: dto.year,
        kind: reserve.kind,
        purpose: reserve.purpose,
        amount,
        planned_until: null,
        release_of: id,
        note: dto.note ?? '',
        basis: {},
      });
      return { ok: true, id: releaseId };
    });
  }

  /** Takes back an entry made by mistake; it stays in the audit trail. */
  async remove(id: string) {
    return masterdataWrite(this.databaseService, async (tx) => {
      const rows = await this.rows(tx);
      const before = rows.find((r) => r.id === id);
      if (!before) throw new NotFoundException({ error: 'not_found' });
      if (rows.some((r) => r.release_of === id))
        throw new ConflictException({
          error: 'reserve_has_releases',
          message: 'Nimm zuerst die Auflösungen dieser Rücklage zurück.',
        });
      await tx.execute(
        sql`delete from charitable_reserves where tenant_id = ${tenantId()} and id = ${id}`,
      );
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'charitable_reserve.delete',
        entity: 'charitable_reserve',
        entityId: id,
        before,
      });
      return { ok: true };
    });
  }

  private async insert(
    tx: DbExecutor,
    row: Omit<ReserveRow, 'created_by' | 'created_at'>,
  ) {
    const actor = currentTenant().email;
    await tx.execute(
      sql`insert into charitable_reserves (id, tenant_id, year, kind, purpose, amount, planned_until, release_of, note, basis, created_by)
        values (${row.id}, ${tenantId()}, ${row.year}, ${row.kind}, ${row.purpose}, ${row.amount},
          ${row.planned_until}, ${row.release_of}, ${row.note}, ${JSON.stringify(row.basis)}::jsonb, ${actor})`,
    );
    await writeAudit(tx, {
      actor,
      action: row.release_of
        ? 'charitable_reserve.release'
        : 'charitable_reserve.create',
      entity: 'charitable_reserve',
      entityId: row.id,
      after: row,
    });
  }
}
