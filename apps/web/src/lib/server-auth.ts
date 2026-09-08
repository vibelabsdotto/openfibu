import { cookies } from "next/headers";
import { serverApiFetch } from "./api";

export type ServerUser = {
  id: string;
  email: string;
  name?: string;
  role?: "owner" | "member";
  disabled?: boolean;
};

type GetSessionResponse = {
  user?: Partial<ServerUser> | null;
} | null;

/**
 * Better-Auth-Session serverseitig prüfen (Contract §5):
 * GET /api/auth/get-session mit durchgereichtem Cookie, cache: 'no-store'.
 * Liefert den User oder null bei ungültiger Session. API-Ausfälle werfen Fehler.
 */
export async function getSession(): Promise<{ user: ServerUser } | null> {
  const jar = await cookies();
  const cookie = jar.toString();
  // Cookie-free healthchecks cannot have a session. Do not spend the shared
  // API auth rate limit on them or tie the login page's health to the API.
  if (!cookie) return null;
  try {
    const data = await serverApiFetch<GetSessionResponse>("/api/auth/get-session", cookie);
    const user = data?.user;
    if (!user || !user.id || !user.email || user.disabled === true) return null;
    return { user: { id: user.id, email: user.email, name: user.name, role: user.role === "owner" ? "owner" : "member" } };
  } catch {
    // Ein Transportfehler ist kein Logout. Keine rohen API-/Cookie-Daten melden.
    throw new Error("Anmeldung konnte nicht geprüft werden. Bitte erneut versuchen.");
  }
}
