// Notify mounted views even after a lost response. Verification GETs stay uncached.
export async function apiFetch(path: string, options: RequestInit) {
  const method = options.method ?? "GET"
  try {
    return await fetch(path, options)
  } finally {
    if (method !== "GET" && !path.includes("/operations") && typeof window !== "undefined") {
      const area = path.split("/")[2]
      const groups = ["dashboard"]
      if (area === "contacts" || area === "articles") groups.push("company", "invoices")
      else if (area === "tokens") {
        // Only the setup checklist shows whether a token exists.
      } else if (area === "banking" && !path.includes("/imports/")) groups.push("bank")
      else groups.push("invoices", "documents", "bookkeeping", "tax", "bank")
      window.dispatchEvent(new CustomEvent("openfibu:change", { detail: groups }))
    }
  }
}
