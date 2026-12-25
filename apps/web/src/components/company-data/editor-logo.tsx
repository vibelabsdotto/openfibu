"use client"

import { useEffect, useMemo, useRef } from "react"
import { useQuery } from "@tanstack/react-query"
import { queryOptions, rarelyChanged } from "@/lib/resources"
import { ImageIcon, UploadIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FieldDescription, FieldLegend, FieldSet } from "@/components/ui/field"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { CompanyDataApiError, companyDataError, companyLogoQuery, type CompanyDataOwner } from "@/lib/company-data-api"
import type { Contact } from "@/lib/company-data"

const formats = "PNG oder JPEG. Größere PNGs verkleinert die App."

/** ok: the stored file loads. unreadable: the server has no valid file for
 * the reference, so issuing an invoice fails. unknown: the read itself failed
 * (network, session, server), which says nothing about the file. */
export type LogoState = "ok" | "unreadable" | "unknown"
/** The hidden file input, so other parts of the page can open the picker. */
export const LOGO_FILE_INPUT_ID = "company-logo-file"
function logoState(cause: unknown): LogoState {
  return cause instanceof CompanyDataApiError && cause.code === "logo_not_available" ? "unreadable" : "unknown"
}

export function EditorLogo({ contact, owner, disabled, dirty, file, onFileChange, onUpload, onAvailable, error: uploadError, retry }: {
  contact?: Contact; owner: CompanyDataOwner; disabled: boolean; dirty: boolean; file: File | null
  onFileChange: (file: File | null) => void; onUpload: () => void
  /** Error of the last upload; retry: its outcome is unclear, offer to send again. */
  error?: string | null; retry?: boolean
  /** Reports whether the stored logo file could be read. */
  onAvailable?: (state: LogoState) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const id = contact?.id
  const reference = contact?.company_details?.logo_path ?? ""
  const canUpload = contact?.entity_type === "company" && contact.types.includes("own")
  const { data: blob, error: failure } = useQuery({
    ...queryOptions(companyLogoQuery(owner, id ?? "", reference)), staleTime: rarelyChanged, enabled: !!id && !!reference,
  })
  const state: LogoState | null = failure ? logoState(failure) : blob ? "ok" : null
  useEffect(() => { if (state) onAvailable?.(state) }, [state, onAvailable])
  const stored = useMemo(() => blob ? URL.createObjectURL(blob) : null, [blob])
  useEffect(() => () => { if (stored) URL.revokeObjectURL(stored) }, [stored])
  const current = failure ? null : stored
  // Show the chosen file itself, not the stored logo it would replace.
  const selected = useMemo(() => file ? URL.createObjectURL(file) : null, [file])
  useEffect(() => () => { if (selected) URL.revokeObjectURL(selected) }, [selected])
  const blocked = disabled || dirty
  // A stored reference without a readable file is a missing logo, not two states.
  const missing = !!reference && !current && state === "unreadable"
  const unchecked = !!reference && !current && state === "unknown"
  return <FieldSet disabled={disabled}>
    <FieldLegend>Logo</FieldLegend>
    <FieldDescription>Erscheint oben rechts auf deinen Rechnungs-PDFs.</FieldDescription>
    <Item variant="outline" className="items-center">
      <ItemMedia className="h-16 w-32 justify-start rounded-md bg-muted/40 p-2">
        {selected
          ? <img src={selected} alt="Ausgewähltes Logo" width={240} height={120} className="size-full object-contain object-left" />
          : current
          ? <img src={current} alt={`Gespeichertes Logo von ${contact?.display_name ?? "Unternehmen"}`} width={240} height={120} className="size-full object-contain object-left" />
          : <ImageIcon className="mx-auto text-muted-foreground" aria-hidden />}
      </ItemMedia>
      <ItemContent className="min-w-48">
        <ItemTitle className="line-clamp-none break-all">{file ? file.name : current ? "Aktuelles Logo" : missing ? "Logo nicht lesbar" : unchecked ? "Logo nicht geladen" : reference ? "Logo wird geladen …" : "Noch kein Logo"}</ItemTitle>
        <ItemDescription>
          {!canUpload ? "Speichere das Firmenprofil zuerst. Danach kannst du ein Logo hochladen."
            : file ? "Lade das Logo hoch oder verwirf die Auswahl, bevor du weitere Angaben speicherst."
            : dirty ? "Speichere zuerst deine Änderungen, dann kannst du das Logo hochladen."
            : missing ? `Ohne lesbares Logo lässt sich keine Rechnung ausstellen. Bitte neu hochladen. ${formats}`
            : unchecked ? `${companyDataError(failure)} Lade die Seite neu, um das Logo zu prüfen.`
            : formats}
        </ItemDescription>
        {uploadError && <ItemDescription role="alert" className="text-destructive">{uploadError}{retry && " Erneut hochladen speichert dasselbe Bild noch einmal."}</ItemDescription>}
      </ItemContent>
      {canUpload && <ItemActions className="flex-wrap">
        <input ref={input} id={LOGO_FILE_INPUT_ID} type="file" hidden accept="image/png,image/jpeg,.png,.jpg,.jpeg" onChange={(event) => { onFileChange(event.target.files?.[0] ?? null); event.target.value = "" }} />
        {file ? <>
          <Button type="button" disabled={blocked} onClick={onUpload}><UploadIcon data-icon="inline-start" />{retry ? "Erneut hochladen" : "Logo hochladen"}</Button>
          <Button type="button" variant="ghost" size="icon" aria-label="Logoauswahl verwerfen" disabled={disabled} onClick={() => onFileChange(null)}><XIcon /></Button>
        </> : <Button type="button" variant="outline" disabled={blocked} onClick={() => input.current?.click()}>{current ? "Logo ersetzen" : missing ? "Neu hochladen" : "Logo auswählen"}</Button>}
      </ItemActions>}
    </Item>
  </FieldSet>
}
