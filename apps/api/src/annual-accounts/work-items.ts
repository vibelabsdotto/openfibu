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
      changed,
      figures,
      fingerprint: print,
      link: d.link,
      command: d.command,
      before_taxes: d.before_taxes ?? true,
    };
  });
}
