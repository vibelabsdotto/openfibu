/** The paperwork that is handed over. It floats in the hero, falls, and ends up in order at the bottom. */
export const PAPERS = ["beleg", "rechnung", "ustva", "umsatz", "mahnung", "zettel"] as const;
export type PaperKind = (typeof PAPERS)[number];
