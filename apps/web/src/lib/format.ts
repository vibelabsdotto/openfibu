// Geld-Formatierung (Contract §1/§5): API liefert amount (Minor Units, SCALE=4)
// + amount_eur (String, 2 Dezimalen). Angezeigt wird immer amount_eur + EUR.

const eurFmt = new Intl.NumberFormat("de-DE", {
  style: "currency",
  currency: "EUR",
});

/** "19.99" → "19,99 €". Fallback "—" bei leer/ungültig. */
export function money(eur: string | number | null | undefined): string {
  if (eur === null || eur === undefined || eur === "") return "—";
  const n = typeof eur === "number" ? eur : Number(String(eur).replace(/\s/g, "").replace(",", "."));
  if (!Number.isFinite(n)) return "—";
  return eurFmt.format(n);
}

/** Minor Units (SCALE=4) → "19,99 €". */
export function moneyMinor(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return "—";
  return money(minor / 10000);
}

/**
 * Deutsche Eingabe ("1.234,56" / "19.99" / 19.99) → API-Format "1234.56".
 * Wirft bei ungültiger Eingabe.
 */
export function toEurString(input: string | number): string {
  const raw = typeof input === "number" ? String(input) : input;
  const t = raw.trim().replace(/\s/g, "");
  if (!t) throw new Error("Ungültiger Betrag");
  // Preserve the API's four decimal places; never round a unit price to cents.
  const normalized = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t;
  if (!/^-?\d+(\.\d{1,4})?$/.test(normalized)) throw new Error("Ungültiger Betrag");
  const negative = normalized.startsWith("-");
  const [whole, fraction = ""] = normalized.replace(/^-/, "").split(".");
  const minor = BigInt(whole) * BigInt(10000) + BigInt(fraction.padEnd(4, "0"));
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Betrag ist zu groß");
  return `${negative && minor !== BigInt(0) ? "-" : ""}${BigInt(whole)}.${fraction.padEnd(2, "0")}`;
}

/** ISO-Datum → "03.09.2026", leer → "—". */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString("de-DE");
}

/** ISO-Timestamp → "03.09.2026, 14:22". */
export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });
}

/** YYYY-MM-DD für <input type="date">. */
export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
