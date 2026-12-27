import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import { InstalledVersion } from "@/components/settings/update-settings"

it.each([
  { current: "0.1.1", guide: "coolify" as const, shown: ["Version 0.1.1", "https://openfibu.io/docs/coolify#aktualisieren"] },
  { current: "0.1.1", guide: "terminal" as const, shown: ["Version 0.1.1", "https://openfibu.io/docs/aktualisieren#ohne-den-updater"] },
  { current: "0.1.1", guide: null, shown: ["Version 0.1.1", "Betreiber"] },
  { current: null, guide: "terminal" as const, shown: ["Selbst gebaute Version", "https://openfibu.io/docs/aktualisieren#ohne-den-updater"] },
])("names version $current and the way to a new one: $guide", ({ shown, ...props }) => {
  const html = renderToStaticMarkup(createElement(InstalledVersion, props))
  for (const text of shown) expect(html).toContain(text)
})
