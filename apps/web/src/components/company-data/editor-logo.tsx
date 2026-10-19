"use client"

import Image from "next/image"
import { useEffect, useMemo, useRef, useState } from "react"
import { ImageIcon, UploadIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FieldDescription, FieldLegend, FieldSet } from "@/components/ui/field"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { CompanyDataApiError, companyDataError, readCompanyLogo, type CompanyDataOwner } from "@/lib/company-data-api"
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
  const [preview, setPreview] = useState<{ url: string; id: string; reference: string } | null>(null)
  const [error, setError] = useState<{ message: string; state: LogoState } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const id = contact?.id
  const reference = contact?.company_details?.logo_path ?? ""
  const canUpload = contact?.entity_type === "company" && contact.types.includes("own")
  useEffect(() => {
    if (!id || !reference) return
    const controller = new AbortController()
    let active = true
    let objectUrl: string | undefined
    readCompanyLogo(id, owner, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
      .then((blob) => {
        if (!active) return
        objectUrl = URL.createObjectURL(blob)
        setPreview({ url: objectUrl, id, reference })
        setError(null)
        onAvailable?.("ok")
      }).catch((cause) => {
        if (!active) return
        const state = logoState(cause)
        setError({ message: companyDataError(cause), state })
        onAvailable?.(state)
      })
    return () => { active = false; controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [id, reference, owner, onAvailable])
  const current = preview && preview.id === id && preview.reference === reference ? preview : null
  // Show the chosen file itself, not the stored logo it would replace.
  const selected = useMemo(() => file ? URL.createObjectURL(file) : null, [file])
  useEffect(() => () => { if (selected) URL.revokeObjectURL(selected) }, [selected])
  const blocked = disabled || dirty
  // A stored reference without a readable file is a missing logo, not two states.
  const missing = !!reference && !current && error?.state === "unreadable"
  const unchecked = !!reference && !current && error?.state === "unknown"
  return <FieldSet disabled={disabled}>
    <FieldLegend>Logo</FieldLegend>
    <FieldDescription>Erscheint oben rechts auf deinen Rechnungs-PDFs.</FieldDescription>
    <Item variant="outline" className="items-center">
      <ItemMedia className="h-16 w-32 justify-start rounded-md bg-muted/40 p-2">
        {selected
          ? <Image src={selected} alt="Ausgewähltes Logo" width={240} height={120} unoptimized className="size-full object-contain object-left" />
          : current
          ? <Image src={current.url} alt={`Gespeichertes Logo von ${contact?.display_name ?? "Unternehmen"}`} width={240} height={120} unoptimized className="size-full object-contain object-left" />
          : <ImageIcon className="mx-auto text-muted-foreground" aria-hidden />}
      </ItemMedia>
      <ItemContent className="min-w-48">
        <ItemTitle className="line-clamp-none break-all">{file ? file.name : current ? "Aktuelles Logo" : missing ? "Logo nicht lesbar" : unchecked ? "Logo nicht geladen" : reference ? "Logo wird geladen …" : "Noch kein Logo"}</ItemTitle>
        <ItemDescription>
          {!canUpload ? "Speichere das Firmenprofil zuerst. Danach kannst du ein Logo hochladen."
            : file ? "Lade das Logo hoch oder verwirf die Auswahl, bevor du weitere Angaben speicherst."
            : dirty ? "Speichere zuerst deine Änderungen, dann kannst du das Logo hochladen."
            : missing ? `Ohne lesbares Logo lässt sich keine Rechnung ausstellen. Bitte neu hochladen. ${formats}`
            : unchecked ? `${error?.message} Lade die Seite neu, um das Logo zu prüfen.`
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
