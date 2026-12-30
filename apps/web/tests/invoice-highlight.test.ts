import { describe, expect, it } from "vitest"
import { highlightParts, toggleHighlight, withoutHighlight } from "@/lib/highlight"

/** `[` and `]` stand for the selection, `|` for the cursor. */
function toggle(marked: string) {
  const start = marked.search(/[[|]/)
  const end = marked.includes("]") ? marked.indexOf("]") - 1 : start
  return toggleHighlight(marked.replace(/[[\]|]/g, ""), start, end)
}

describe("Hervorheben", () => {
  it("marks the selection without the spaces around it", () => {
    expect(toggle("Bitte[ neue IBAN ]beachten").value).toBe("Bitte **neue IBAN** beachten")
  })
  it("marks the line of the cursor when nothing is selected", () => {
    expect(toggle("Danke.\nNeue |IBAN\nGruß").value).toBe("Danke.\n**Neue IBAN**\nGruß")
    expect(toggle("|\nText").value).toBe("\nText")
  })
  it("removes the mark with a second click", () => {
    const once = toggle("Bitte [neue IBAN] beachten")
    expect(toggleHighlight(once.value, once.start, once.end).value).toBe("Bitte neue IBAN beachten")
    expect(toggle("Bitte **neue |IBAN** beachten").value).toBe("Bitte neue IBAN beachten")
    expect(toggle("Bitte **[neue] IBAN** beachten").value).toBe("Bitte neue IBAN beachten")
  })
  it("merges marks the selection touches", () => {
    expect(toggle("[Bitte **neue] IBAN** und **BIC** beachten").value).toBe("**Bitte neue IBAN** und **BIC** beachten")
  })
  it("leaves other asterisks as written", () => {
    for (const text of ["*** Achtung ***", "2 ** 3 ** 4", "Preis** ab Lager", "a * b"]) {
      expect(withoutHighlight(text)).toBe(text)
      expect(highlightParts(text)).toEqual([{ text, highlighted: false }])
    }
  })
  it("splits a text into plain and highlighted parts", () => {
    expect(highlightParts("Bitte **neue\nIBAN**!")).toEqual([
      { text: "Bitte ", highlighted: false }, { text: "neue\nIBAN", highlighted: true }, { text: "!", highlighted: false },
    ])
  })
})
