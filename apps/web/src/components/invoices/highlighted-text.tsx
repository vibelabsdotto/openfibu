import { highlightParts } from "@/lib/highlight"

/** Saved invoice text as the PDF shows it. */
export function HighlightedText({ text }: { text: string }) {
  return highlightParts(text).map((part, index) =>
    part.highlighted ? <strong key={index} className="font-semibold text-destructive">{part.text}</strong> : part.text)
}
