"use client"

import { useState, type RefObject } from "react"
import { FileTextIcon, UploadIcon, XIcon } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { DOCUMENT_ACCEPT, documentSize } from "@/lib/documents"

/** Dateiauswahl mit Ablagefläche. Prüfung und Upload bleiben beim Aufrufer. */
export function DocumentFileField({ id, file, issue, disabled, inputRef, onChoose, onClear }: {
  id: string
  file: File | null
  issue?: string
  disabled: boolean
  inputRef: RefObject<HTMLInputElement | null>
  onChoose: (files: FileList | File[]) => void
  onClear: () => void
}) {
  const [dragging, setDragging] = useState(false)
  return <Field data-invalid={!!issue} data-disabled={disabled}>
    <FieldLabel htmlFor={id} className="sr-only">Originaldatei</FieldLabel>
    <input ref={inputRef} id={id} type="file" className="sr-only" tabIndex={-1} accept={DOCUMENT_ACCEPT} aria-invalid={!!issue}
      disabled={disabled} onChange={(event) => { if (event.target.files?.length) onChoose(event.target.files) }} />
    {file ? <Item variant="outline">
      <ItemMedia variant="icon"><FileTextIcon /></ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="break-all">{file.name}</ItemTitle>
        <ItemDescription>{documentSize(file.size)}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => inputRef.current?.click()}>Andere Datei</Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Ausgewählte Datei entfernen" disabled={disabled} onClick={onClear}><XIcon /></Button>
      </ItemActions>
    </Item>
      : <Empty
        className={cn("border transition-colors", dragging && "border-primary bg-muted/50")}
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = disabled ? "none" : "copy"; setDragging(!disabled) }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => { event.preventDefault(); setDragging(false); if (!disabled) onChoose(event.dataTransfer.files) }}
      >
        <EmptyHeader>
          <EmptyMedia variant="icon"><UploadIcon /></EmptyMedia>
          <EmptyTitle>Datei hierher ziehen</EmptyTitle>
          <EmptyDescription>PDF, PNG, JPEG, XML, Text oder ZIP bis 10 MB</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button type="button" variant="outline" disabled={disabled} aria-invalid={!!issue} onClick={() => inputRef.current?.click()}>Datei auswählen</Button>
        </EmptyContent>
      </Empty>}
    {issue && <FieldError>{issue}</FieldError>}
  </Field>
}
