export const money = (minor: number): string =>
  ((minor || 0) / 10_000).toLocaleString('de-DE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
export const day = (iso: string): string =>
  iso.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3.$2.$1');
