import { expect, it } from "vitest"
import { connectRequest, connectTarget, resumeConnect } from "@/lib/connect-request"

const query = "?client_id=a&redirect_uri=https%3A%2F%2Fapp.example%2Fcallback&scope=read+write&exp=1&ba_iat=2&ba_param=exp&ba_param=scope&sig=x%2By%3D"

it("keeps a signed request exactly as the API wrote it", () => {
  expect(connectRequest(query)).toBe(query.slice(1))
  expect(connectRequest("?client_id=a")).toBeNull()
  expect(connectRequest("")).toBeNull()
})
it("starts the request again without the old signature", () => {
  expect(resumeConnect(query.slice(1))).toBe("/api/auth/oauth2/authorize?client_id=a&redirect_uri=https%3A%2F%2Fapp.example%2Fcallback&scope=read+write")
  expect(resumeConnect(query.slice(1) + "&prompt=login")).toBeNull()
})
it("names where the access goes, not what the app claims", () => {
  const to = (uri: string) => connectTarget(new URLSearchParams({ redirect_uri: uri }).toString())
  expect(to("https://app.example/callback")).toBe("app.example")
  expect(to("http://localhost:4100/callback")).toBe("ein Programm auf diesem Gerät")
  expect(to("beispiel://callback")).toBe("die App hinter beispiel://")
})
