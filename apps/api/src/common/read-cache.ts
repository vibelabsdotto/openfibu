import { createHash } from 'node:crypto';

export interface CachedBody {
  json: string;
  etag: string;
  /** Compressed copies, made once by http-compression.ts. */
  encoded: Map<string, Promise<Buffer>>;
}

/** Enough for the heavy views of some hundred companies. */
const MAX_CHARS = 64 * 1024 * 1024;

const berlinDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
});

/** Rules look at the day in Berlin or in UTC. The booking controls use the
 * time zone of the company's policy, and every zone starts its day on a full
 * quarter of an hour. */
export function clockPart(route: string, now = new Date()): string {
  return route === '/v1/bookings/controls'
    ? String(Math.floor(now.getTime() / 900_000))
    : `${berlinDay.format(now)} ${now.toISOString().slice(0, 10)}`;
}

/** Finished answers of pure reads. The key contains the database snapshot, so
 * an entry is never wrong, only never asked for again. The oldest go first. */
export class ReadCache {
  private readonly entries = new Map<string, CachedBody>();
  private readonly running = new Map<string, Promise<CachedBody>>();
  private chars = 0;

  constructor(private readonly maxChars = MAX_CHARS) {}

  get(key: string): CachedBody | undefined {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry;
  }

  /** Equal requests at the same time share one computation. */
  compute(key: string, read: () => Promise<unknown>): Promise<CachedBody> {
    const running = this.running.get(key);
    if (running) return running;
    const started = read()
      .then((value) => {
        const json = JSON.stringify(value);
        const entry: CachedBody = {
          json,
          etag: `W/"${createHash('sha256').update(json).digest('base64url')}"`,
          encoded: new Map(),
        };
        this.store(key, entry);
        return entry;
      })
      .finally(() => this.running.delete(key));
    this.running.set(key, started);
    return started;
  }

  private store(key: string, entry: CachedBody): void {
    if (entry.json.length > this.maxChars / 4) return;
    this.entries.set(key, entry);
    this.chars += entry.json.length;
    for (const [oldest, { json }] of this.entries) {
      if (this.chars <= this.maxChars) break;
      this.entries.delete(oldest);
      this.chars -= json.length;
    }
  }
}

/**
 * The only routes whose answers are kept. A route belongs here when its handler
 * writes nothing, always returns an object, depends on nothing but the database,
 * the signed-in user and the day, and sets no headers of its own.
 */
export const CACHED_READS: ReadonlySet<string> = new Set([
  '/v1/articles',
  '/v1/asset-categories',
  '/v1/assets',
  '/v1/assets/:id',
  '/v1/assets/acquisitions',
  '/v1/assets/register',
  '/v1/bank-accounts',
  '/v1/bookings',
  '/v1/bookings/:id',
  '/v1/bookings/:id/evidence',
  '/v1/bookings/bank-transactions',
  '/v1/bookings/bank-transactions/:id',
  '/v1/bookings/bank-transactions/:id/candidates',
  '/v1/bookings/controls',
  '/v1/bookings/journal',
  '/v1/bookings/journal/:id',
  '/v1/bookings/tax-cases',
  '/v1/categories',
  '/v1/closings',
  '/v1/closings/:id',
  '/v1/closings/years',
  '/v1/closings/years/:year',
  '/v1/closings/years/:year/ebilanz/:report',
  '/v1/company-tax/forecast',
  '/v1/company-tax/limits',
  '/v1/company-tax/vat',
  '/v1/contacts',
  '/v1/contacts/:id',
  '/v1/contacts/:id/history',
  '/v1/dashboard',
  '/v1/dashboard/worklist',
  '/v1/deadlines',
  '/v1/documents',
  '/v1/documents/:id',
  '/v1/euer',
  '/v1/filings',
  '/v1/filings/:id',
  '/v1/invoice-templates',
  '/v1/invoices',
  '/v1/invoices/:id',
  '/v1/invoices/:id/refunds',
  '/v1/invoices/:id/tax-supplements',
  '/v1/invoices/payment-matches',
  '/v1/number-ranges',
  '/v1/open-items',
  '/v1/periods',
  '/v1/periods/:period/lock-preview',
  '/v1/periods/overview',
  '/v1/quotes',
  '/v1/quotes/:id',
  '/v1/reminders',
  '/v1/reports/asset-register',
  '/v1/reports/balance-sheet',
  '/v1/reports/income-statement',
  '/v1/reports/ledger',
  '/v1/reports/statutory-reserve',
  '/v1/reports/trial-balance',
  '/v1/skr',
  '/v1/stats',
  '/v1/tax-supplements/open',
  '/v1/ustva/cases',
  '/v1/ustva/preview',
  '/v1/zm/preview',
]);
