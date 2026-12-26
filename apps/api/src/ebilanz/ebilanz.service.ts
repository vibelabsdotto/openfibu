import { isCashClosing } from '../annual-accounts/cash-closing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import {
  adjustmentOptions,
  closingEBilanz,
  ebilanzXml,
  previewEBilanz,
  type ClosingReport,
  type EBilanz,
} from '../annual-accounts/xbrl';
import { wrapForElster } from '../annual-accounts/xbrl/envelope';
import { AnnualService, type ClosingKey } from '../closings/annual.service';
import { ClosingsService } from '../closings/closings.service';
import { writeAudit, type DbExecutor } from '../common/audit';
import { currentTenant, tenantId } from '../common/tenant';
import { DatabaseService } from '../database/database.service';
import { DocumentsService } from '../documents/documents.service';
import { today } from '../legal-forms/legal-forms.service';
import type { FiscalYear } from '../legal-forms/profile';
import {
  callEric,
  EricBusyError,
  ericSetup,
  type EricMessage,
  type EricResult,
  type EricStatus,
} from './eric';

/** Check and transmission of the E-Bilanz with ERiC. Every transmission is
 * written down before it starts, so an interrupted one is never repeated by
 * accident. Certificate and PIN are only handed on, never kept. */

/** Where the transmissions of a fiscal year are stored. */
type Place = Pick<FiscalYear, 'year' | 'part'>;
const KIND = 'ebilanz_transmission';
/** A transmission that never reported back counts as unclear after this. */
const LOST_AFTER_MS = 10 * 60 * 1000;

const PACKAGE = { annual: 'ebilanz', opening: 'opening_ebilanz' } as const;

export type TransmissionState =
  | 'sending'
  | Exclude<EricStatus, 'hints'>
  /** Unclear, and the owner found out that nothing arrived. */
  | 'not_arrived';

export interface Transmission {
  id: string;
  report: ClosingReport;
  closing_id: string;
  closing_version: number;
  test: boolean;
  state: TransmissionState;
  /** ISO time of the start. */
  started_at: string;
  by: string;
  text: string;
  code: number | null;
  messages: EricMessage[];
  ticket: string;
  eric_version: string;
  /** Of the file handed to ERiC. */
  sha256: string;
  document_id: string | null;
  reason: string;
}

@Injectable()
export class EBilanzService {
  constructor(
    private readonly database: DatabaseService,
    private readonly annual: AnnualService,
    private readonly closings: ClosingsService,
    private readonly documents: DocumentsService,
  ) {}

  /** Preview of the live year with everything needed to send it. */
  async year(key: ClosingKey, report: ClosingReport) {
    return this.annual.read(async (tx) => {
      const annual = await this.annual.withBalance(tx, key);
      const built = this.required(closingEBilanz(annual, report, today()));
      const { missing } = ericSetup();
      const { year } = key;
      return {
        year,
        report,
        file: `${report === 'annual' ? 'openfibu-ebilanz' : 'openfibu-eroeffnungsbilanz'}-${year}.xbrl`,
        ...previewEBilanz(built),
        adjustment_positions: adjustmentOptions(built),
        sending: { ready: missing.length === 0, missing },
        transmissions: await this.transmissions(tx, annual.period),
      };
    });
  }

  /** All own checks, then the official one where ERiC is set up. Nothing is
   * sent. `valid` is null as long as the official check has not run. */
  async check(key: ClosingKey, report: ClosingReport) {
    const annual = await this.annual.read((tx) =>
      this.annual.withBalance(tx, key),
    );
    const built = this.valid(closingEBilanz(annual, report, today()));
    const missing = ericSetup().missing;
    if (missing.length) {
      // Building the file is part of the own checks.
      ebilanzXml(built);
      return {
        valid: null,
        code: null,
        text: 'Die Prüfung in OpenFibu ist ohne Fehler. Es fehlt nur die amtliche Prüfung mit ERiC. Die richtet der Betreiber des Servers ein.',
        messages: built.issues.map((i) => ({
          level: 'warning' as const,
          text: i.message,
        })),
        eric_version: null,
        missing,
      };
    }
    const { library, xml } = this.prepare(built, true);
    const result = await this.eric(() =>
      callEric({
        action: 'validate',
        library,
        data_kind: `Bilanz_${built.report.taxonomy}`,
        xml,
      }),
    );
    return {
      valid: result.status === 'accepted' || result.status === 'hints',
      code: result.code,
      text: result.text,
      messages: result.messages,
      eric_version: result.version,
      missing,
    };
  }

  /** `real`: not a test. Only for a signed version, once. */
  async send(
    closingId: string,
    report: ClosingReport,
    input: { certificate: Buffer; pin: string; real: boolean },
  ): Promise<{ transmission: Transmission; note: string }> {
    this.owner();
    const { certificate, pin, real } = input;
    // PKCS#12 is a DER sequence.
    if (certificate[0] !== 0x30)
      throw new BadRequestException({
        error: 'ebilanz_certificate_invalid',
        message: 'Das ist keine Zertifikatsdatei (.pfx).',
      });
    const closing = await this.closings.get(closingId);
    const { annual } = closing.snapshot;
    if (!annual || isCashClosing(annual))
      throw new NotFoundException({ error: 'not_found' });
    const built = this.valid(
      closingEBilanz(
        annual,
        report,
        new Date(closing.created_at).toLocaleDateString('sv-SE', {
          timeZone: 'Europe/Berlin',
        }),
      ),
    );
    const { library, xml } = this.prepare(built, !real);
    const started: Transmission = {
      id: randomUUID(),
      report,
      closing_id: closingId,
      closing_version: closing.version,
      test: !real,
      state: 'sending',
      started_at: new Date().toISOString(),
      by: currentTenant().email,
      text: '',
      code: null,
      messages: [],
      ticket: '',
      eric_version: '',
      sha256: createHash('sha256').update(xml).digest('hex'),
      document_id: null,
      reason: '',
    };
    await this.write(async (tx) => {
      if (real) {
        await this.closings.assertSubmittable(tx, closingId, PACKAGE[report]);
        this.assertNoneOpen(await this.transmissions(tx, closing), report);
      }
      await this.store(tx, closing, started);
    });

    let result: EricResult;
    try {
      result = await this.eric(() =>
        callEric({
          action: 'send',
          library,
          data_kind: `Bilanz_${built.report.taxonomy}`,
          xml,
          certificate,
          pin,
        }),
      );
    } catch (error) {
      const busy = error instanceof ConflictException; // another call, never started
      await this.finish(closing, {
        ...started,
        state: busy ? 'failed' : 'unclear',
        text: busy ? 'Nicht gestartet.' : 'Die Übermittlung wurde abgebrochen.',
      });
      throw error;
    }
    const finished: Transmission = {
      ...started,
      state: result.status === 'hints' ? 'unclear' : result.status,
      text: result.text,
      code: result.code,
      messages: result.messages,
      ticket: result.ticket,
      eric_version: result.version,
    };
    // First the outcome: nothing after this may lose it.
    await this.finish(closing, finished);
    if (!real || finished.state !== 'accepted')
      return { transmission: finished, note: '' };
    return this.record(closing, finished, result, xml);
  }

  /** Stores the protocol and the submission of an accepted transmission. */
  private async record(
    place: Place,
    accepted: Transmission,
    result: EricResult,
    xml: string,
  ): Promise<{ transmission: Transmission; note: string }> {
    const submitted_on = today();
    const { year } = place;
    let transmission = accepted;
    try {
      const document = await this.documents.create(
        {
          date: submitted_on,
          info: `E-Bilanz ${year}: Protokoll der Übermittlung ${accepted.ticket}`,
          counterparty: 'Finanzamt',
        },
        result.pdf
          ? { filename: `ebilanz-${year}-protokoll.pdf`, buffer: result.pdf }
          : {
              filename: `ebilanz-${year}-antwort.xml`,
              buffer: Buffer.from(result.response, 'utf8'),
            },
      );
      transmission = { ...accepted, document_id: document.id };
      await this.finish(place, transmission);
      await this.closings.submit(
        accepted.closing_id,
        {
          package: PACKAGE[accepted.report],
          submitted_on,
          document_id: document.id,
          reference: accepted.ticket.slice(0, 200),
          note: 'Von OpenFibu gesendet.',
        },
        [
          {
            name: 'uebermittlung.xml',
            type: 'application/xml; charset=utf-8',
            content: Buffer.from(xml, 'utf8'),
          },
          {
            name: 'serverantwort.xml',
            type: 'application/xml; charset=utf-8',
            content: Buffer.from(result.response, 'utf8'),
          },
        ],
      );
      return {
        transmission,
        note: result.pdf
          ? ''
          : 'Das Protokoll konnte nicht gedruckt werden. Abgelegt ist die Antwort des Servers.',
      };
    } catch {
      return {
        transmission,
        note: `Die E-Bilanz ist angekommen (Ticket ${accepted.ticket}), aber die Ablage hat nicht geklappt. Bitte die Einreichung von Hand festhalten.`,
      };
    }
  }

  /** The owner asked the tax office: an unclear transmission never arrived. */
  async clear(key: ClosingKey, id: string, reason: string) {
    this.owner();
    return this.write(async (tx) => {
      const place = await this.annual.place(tx, key);
      const open = (await this.transmissions(tx, place)).find(
        (t) => t.id === id,
      );
      if (!open) throw new NotFoundException({ error: 'not_found' });
      if (open.state !== 'unclear')
        throw new ConflictException({
          error: 'ebilanz_not_unclear',
          message: 'Diese Übermittlung ist nicht unklar.',
        });
      await this.store(tx, place, {
        ...open,
        state: 'not_arrived',
        reason: reason.trim(),
      });
      return { transmissions: await this.transmissions(tx, place) };
    });
  }

  private assertNoneOpen(
    transmissions: ReadonlyArray<Transmission & { recorded: boolean }>,
    report: ClosingReport,
  ) {
    const open = transmissions.find(
      (t) =>
        !t.test &&
        t.report === report &&
        // Recorded by hand: it did arrive.
        (t.state === 'sending' || (t.state === 'unclear' && !t.recorded)),
    );
    if (open)
      throw new ConflictException({
        error: 'ebilanz_unclear',
        message:
          open.state === 'sending'
            ? 'Diese E-Bilanz wird gerade gesendet.'
            : 'Bei der letzten Übermittlung ist unklar, ob sie angekommen ist. Frage zuerst beim Finanzamt nach und trage das Ergebnis ein.',
      });
    // Accepted, but the submission is not recorded yet: same version again.
    const accepted = transmissions.find(
      (t) =>
        !t.test && t.report === report && t.state === 'accepted' && !t.recorded,
    );
    if (accepted)
      throw new ConflictException({
        error: 'ebilanz_already_sent',
        message: `Diese E-Bilanz ist schon angekommen (Ticket ${accepted.ticket}). Halte zuerst die Einreichung fest.`,
      });
  }

  /** Newest state of every transmission of a year, oldest first. */
  private async transmissions(
    tx: DbExecutor,
    place: Place,
  ): Promise<Array<Transmission & { recorded: boolean }>> {
    const result = await tx.execute(
      sql`select i.data, exists(select 1 from closing_submissions s
            where s.tenant_id=i.tenant_id and s.closing_id::text=i.data->>'closing_id'
              and s.kind=case i.data->>'report' when 'opening' then ${PACKAGE.opening} else ${PACKAGE.annual} end) as recorded
        from (select distinct on (data->>'id') tenant_id, data from closing_inputs
          where tenant_id=${tenantId()} and year=${place.year} and part=${place.part ?? 0} and kind=${KIND}
          order by data->>'id', version desc) i
        order by i.data->>'started_at'`,
    );
    return (
      result.rows as Array<{ data: Transmission; recorded: boolean }>
    ).map(({ data, recorded }) => ({
      ...data,
      recorded,
      ...(data.state === 'sending' &&
      Date.now() - Date.parse(data.started_at) > LOST_AFTER_MS
        ? {
            state: 'unclear' as const,
            text: 'Der Server wurde während der Übermittlung beendet.',
          }
        : {}),
    }));
  }

  private finish(place: Place, data: Transmission) {
    return this.write((tx) => this.store(tx, place, data));
  }

  /** A new version per state, as with every input of the closing. */
  private async store(tx: DbExecutor, place: Place, data: Transmission) {
    const { year, part = 0 } = place;
    const { recorded, ...row } = data as Transmission & { recorded?: boolean };
    void recorded;
    await tx.execute(
      sql`insert into closing_inputs(id,tenant_id,year,part,kind,version,data,created_by)
        select ${randomUUID()}::uuid,${tenantId()}::uuid,${year}::int,${part}::int,${KIND}::text,
          coalesce(max(version),0)+1,${JSON.stringify(row)}::jsonb,${currentTenant().email}::text
        from closing_inputs where tenant_id=${tenantId()} and year=${year} and part=${part} and kind=${KIND}`,
    );
    await writeAudit(tx, {
      actor: currentTenant().email,
      action: `closing.ebilanz.${row.test ? 'test' : 'send'}`,
      entity: 'closing',
      entityId: row.closing_id,
      reason: `E-Bilanz ${year}: ${row.state}`,
      after: row,
    });
  }

  private write<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      return fn(tx);
    });
  }

  private prepare(built: EBilanz, test: boolean) {
    const setup = ericSetup();
    if (!setup.library || setup.missing.length)
      throw new ConflictException({
        error: 'ebilanz_sending_not_set_up',
        message: setup.missing.join(' '),
        missing: setup.missing,
      });
    const { report } = built;
    return {
      library: setup.library,
      xml: wrapForElster({
        report,
        instance: ebilanzXml(built).replace(/^<\?xml[^>]*\?>\s*/, ''),
        // Without a sender the check above has refused the report.
        sender: report.sender!,
        manufacturer_id: setup.manufacturer_id,
        test,
      }),
    };
  }

  private async eric(call: () => Promise<EricResult>): Promise<EricResult> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof EricBusyError)
        throw new ConflictException({
          error: 'ebilanz_busy',
          message:
            'Gerade läuft eine andere Prüfung. Bitte gleich noch einmal versuchen.',
        });
      throw error;
    }
  }

  private required(built: EBilanz | null): EBilanz {
    if (!built) throw new NotFoundException({ error: 'not_found' });
    return built;
  }
  private valid(candidate: EBilanz | null): EBilanz {
    const built = this.required(candidate);
    if (!built.valid) {
      const errors = built.issues.filter((i) => i.level === 'error');
      throw new ConflictException({
        error: 'ebilanz_invalid',
        message: errors.map((i) => i.message).join(' '),
        issues: errors,
      });
    }
    return built;
  }
  private owner() {
    if (currentTenant().role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
  }
}
