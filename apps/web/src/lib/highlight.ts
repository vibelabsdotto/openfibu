/** `**text**` in invoice and quote texts: bold and red in the PDF. Same rule as the API. */
const HIGHLIGHT = /(?<!\*)\*\*(?![\s*])((?:[^*]|\*(?!\*))+?)(?<![\s*])\*\*(?!\*)/g

export function highlightParts(text: string) {
  const parts: { text: string; highlighted: boolean }[] = []
  let end = 0
  for (const match of text.matchAll(HIGHLIGHT)) {
    if (match.index > end) parts.push({ text: text.slice(end, match.index), highlighted: false })
    parts.push({ text: match[1], highlighted: true })
    end = match.index + match[0].length
  }
  if (end < text.length) parts.push({ text: text.slice(end), highlighted: false })
  return parts
}

export const withoutHighlight = (text: string) => text.replace(HIGHLIGHT, "$1")

/** Marks the selection, or removes the mark around it. Without a selection the line counts. */
export function toggleHighlight(value: string, start: number, end: number) {
  const marks = [...value.matchAll(HIGHLIGHT)].map((match) => ({ start: match.index, end: match.index + match[0].length }))
  const around = () => marks.find((mark) => mark.start <= start && mark.end >= end)
  if (start === end && !around()) {
    start = start === 0 ? 0 : value.lastIndexOf("\n", start - 1) + 1
    const next = value.indexOf("\n", end)
    end = next < 0 ? value.length : next
  }
  while (start < end && /\s/.test(value[start])) start++
  while (end > start && /\s/.test(value[end - 1])) end--
  const mark = around()
  if (mark) {
    const text = value.slice(mark.start + 2, mark.end - 2)
    return { value: value.slice(0, mark.start) + text + value.slice(mark.end), start: mark.start, end: mark.start + text.length }
  }
  if (start === end) return { value, start, end }
  const touched = marks.filter((other) => other.start < end && other.end > start)
  const from = Math.min(start, ...touched.map((other) => other.start))
  const to = Math.max(end, ...touched.map((other) => other.end))
  const text = `**${withoutHighlight(value.slice(from, to))}**`
  return { value: value.slice(0, from) + text + value.slice(to), start: from, end: from + text.length }
}
