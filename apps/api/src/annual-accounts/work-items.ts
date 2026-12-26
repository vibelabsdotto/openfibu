import { createHash } from 'node:crypto';
import type { ItemFigure, ItemGroup, StoredItem, WorkItem } from './worklist';

/** One point before it is compared with the stored confirmations. */
export interface WorkDraft {
  key: string;
  group: ItemGroup;
  title: string;
  figures?: ItemFigure[];
  link: string;
  command: string;
  before_taxes?: boolean;
  /** Reason why the point does not apply to this year. */
  skip?: string | null;
  /** Facts from the books that must be settled first. */
  missing?: string[];
  /** Question for the person; without it the books decide alone. */
  confirm?: string;
}

/** `drafted`: the entry exists and waits for the lock of the month. */
export interface PendingDepreciation {
  id: string;
  name: string;
  years: number[];
  drafted?: number[];
}

export function pendingDepreciation(a: PendingDepreciation): string[] {
  const waiting = a.years.filter((y) => a.drafted?.includes(y));
  const open = a.years.filter((y) => !waiting.includes(y));
  return [
    ...(open.length
      ? [`Abschreibung ${open.join(', ')} buchen: ${a.name}`]
      : []),
    ...(waiting.length
      ? [
          `Abschreibung ${waiting.join(', ')} ist noch ein Entwurf: ${a.name}. Sperre den letzten Monat des Jahres.`,
        ]
      : []),
  ];
}

const fingerprint = (key: string, figures: readonly ItemFigure[]) =>
  createHash('sha256')
    .update(
      JSON.stringify([key, figures.map((f) => [f.label, f.amount, f.text])]),
    )
    .digest('hex');

export function workItems(
  drafts: readonly WorkDraft[],
  items: readonly StoredItem[],
): WorkItem[] {
  const stored = new Map(items.map((i) => [i.key, i]));
  return drafts.map((d): WorkItem => {
    const figures = d.figures ?? [];
    const print = fingerprint(d.key, figures);
    const saved = stored.get(d.key);
    const missing = [...(d.missing ?? [])];
    const matches = saved?.status !== 'open' && saved?.confirmed === print;
    const changed =
      !!d.confirm && !!saved && saved.status !== 'open' && !matches;
    const skipped =
      d.skip ??
      // A person may say that a judgement does not apply, never that a
      // difference in the books does not matter.
      (d.confirm && matches && saved?.status === 'not_applicable'
        ? saved.reason
        : null);
    if (d.confirm && !matches) missing.push(d.confirm);
    const status = skipped
      ? d.missing?.length
        ? 'open'
        : 'not_applicable'
      : missing.length
        ? 'open'
        : 'done';
    return {
      key: d.key,
      group: d.group,
      title: d.title,
      check: d.confirm ? 'person' : 'books',
      status,
      missing: status === 'open' ? missing : [],
      reason:
        status === 'not_applicable'
          ? (skipped ?? '')
          : status === 'done'
            ? (saved?.reason ?? '')
            : '',
      confirmed: !!d.confirm && matches,
      changed,
      figures,
      fingerprint: print,
      link: d.link,
      command: d.command,
      before_taxes: d.before_taxes ?? true,
    };
  });
}

const OWN_CONTACT = new Set(['own_company', 'street', 'zip', 'city']);

/** Where the first missing fact about the company is entered. */
export function companyCommand(issues: { code: string }[]): string {
  const code = issues[0]?.code;
  if (!code) return 'openfibu company profile';
  if (OWN_CONTACT.has(code)) return 'openfibu contacts --type own';
  return code.startsWith('partner')
    ? 'openfibu company partners'
    : 'openfibu company profile set --help';
}
