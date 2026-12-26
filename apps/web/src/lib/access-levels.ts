// The API keeps its scope arrays. Forms offer three fixed levels that map onto them.
export const LEVELS = [
  { value: "read", title: "Nur lesen", description: "Daten abrufen und auswerten, nichts ändern.", scopes: ["read"] },
  { value: "write", title: "Lesen und buchen", description: "Für Agents: Belege, Rechnungen, Umsätze und Buchungen bearbeiten.", scopes: ["read", "write"] },
  { value: "admin", title: "Voller Zugriff", description: "Zusätzlich Monate sperren, exportieren sowie Benutzer, Einladungen und Tokens verwalten. Nur für Inhaber.", scopes: ["read", "write", "admin"] },
] as const
export type Level = (typeof LEVELS)[number]["value"]
export const DEFAULT_LEVEL: Level = "write"

export function levelOf(scopes: string[]): (typeof LEVELS)[number] | null {
  return LEVELS.find((level) => level.scopes.length === scopes.length && level.scopes.every((scope) => scopes.includes(scope))) ?? null
}
