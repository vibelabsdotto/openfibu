import { createHash } from "node:crypto"

/** Request and response header that name the browser session of a request. */
export const signInHeader = "x-openfibu-sign-in"

/**
 * Names the session cookie of a request without revealing it: the same cookie
 * always gives the same value, another sign-in another one. No session, no value.
 */
export function signInStamp(cookie = "") {
  const session = cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => /^[^=]*session_token=./.test(part))
    .sort()
    .join(";")
  return session ? createHash("sha256").update("openfibu-sign-in:" + session).digest("base64url") : ""
}
