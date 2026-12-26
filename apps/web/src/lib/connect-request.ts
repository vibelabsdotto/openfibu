/**
 * An app asks for access: the API sends the browser to /sign-in and /connect
 * with the request in the address, signed. It goes back to the API unchanged.
 */
export function connectRequest(search: string): string | null {
  const params = new URLSearchParams(search)
  return params.has("sig") && params.has("client_id") ? params.toString() : null
}

/** Starts the request again, for somebody who is signed in already. */
export function resumeConnect(request: string): string | null {
  const params = new URLSearchParams(request)
  // The app wants a fresh sign-in, so the form stays.
  if (params.get("prompt")?.split(" ").includes("login")) return null
  for (const key of ["sig", "exp", "ba_iat", "ba_param"]) params.delete(key)
  return `/api/auth/oauth2/authorize?${params}`
}

/** Who gets the access. The name is what the app calls itself; this is where it goes. */
export function connectTarget(request: string): string {
  const target = new URL(new URLSearchParams(request).get("redirect_uri") ?? "about:blank")
  if (["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)) return "ein Programm auf diesem Gerät"
  return target.protocol === "https:" ? target.hostname : `die App hinter ${target.protocol}//`
}
