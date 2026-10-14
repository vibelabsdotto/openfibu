"use client"

import Image from "next/image"
import { useEffect, useMemo, useRef, useState } from "react"
import { ImageIcon, UploadIcon, XIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { FieldDescription, FieldLegend, FieldSet } from "@/components/ui/field"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { companyDataError, readCompanyLogo, type CompanyDataOwner } from "@/lib/company-data-api"
import type { Contact } from "@/lib/company-data"
import { EditorFooterAction } from "./editor-shell"

export function EditorLogo({ contact, owner, disabled, dirty, file, onFileChange, onUpload, readOnly = false }: {
  contact?: Contact; owner: CompanyDataOwner; disabled: boolean; dirty: boolean; file: File | null
  onFileChange: (file: File | null) => void; onUpload: () => void; readOnly?: boolean
}) {
  const [preview, setPreview] = useState<{ url: string; id: string; reference: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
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
      }).catch((cause) => { if (active) setError(companyDataError(cause)) })
    return () => { active = false; controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [id, reference, owner])
  const current = preview && preview.id === id && preview.reference === reference ? preview : null
  // Show the chosen file itself, not the stored logo it would replace.
  const selected = useMemo(() => file ? URL.createObjectURL(file) : null, [file])
  useEffect(() => () => { if (selected) URL.revokeObjectURL(selected) }, [selected])
  const blocked = disabled || dirty
  return <FieldSet disabled={!readOnly && disabled}>
    <FieldLegend>Logo</FieldLegend>
    <FieldDescription>Erscheint oben rechts auf deinen Rechnungs-PDFs.</FieldDescription>
    {error && <Alert><AlertTitle>Logo nicht geladen</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <Item variant="outline" className="items-center">
      <ItemMedia className="h-16 w-32 justify-start rounded-md bg-muted/40 p-2">
        {selected
          ? <Image src={selected} alt="Ausgewähltes Logo" width={240} height={120} unoptimized className="size-full object-contain object-left" />
          : current
          ? <Image src={current.url} alt={`Gespeichertes Logo von ${contact?.display_name ?? "Unternehmen"}`} width={240} height={120} unoptimized className="size-full object-contain object-left" />
          : <ImageIcon className="mx-auto text-muted-foreground" aria-hidden />}
      </ItemMedia>
      <ItemContent className="min-w-48">
        <ItemTitle className="line-clamp-none break-all">{file ? file.name : current ? "Aktuelles Logo" : reference ? "Logo gespeichert" : "Noch kein Logo"}</ItemTitle>
        <ItemDescription>
          {readOnly ? "Archivierte Angaben sind schreibgeschützt."
            : !canUpload ? (!contact ? "Speichere das Unternehmen zuerst. Danach kannst du ein Logo hochladen." : "Ein Logo gibt es nur für eigene Unternehmen.")
            : file ? "Lade das Logo hoch oder verwirf die Auswahl, bevor du weitere Angaben speicherst."
            : dirty ? "Speichere zuerst deine Änderungen, dann kannst du das Logo hochladen."
            : "PNG oder JPEG bis 2 MB, höchstens 2048 × 2048 Pixel und 4 Megapixel."}
        </ItemDescription>
      </ItemContent>
      {!readOnly && canUpload && <ItemActions className="flex-wrap">
        <input ref={input} type="file" hidden accept="image/png,image/jpeg,.png,.jpg,.jpeg" onChange={(event) => { onFileChange(event.target.files?.[0] ?? null); event.target.value = "" }} />
        {file ? <>
          <Button type="button" disabled={blocked} onClick={onUpload}><UploadIcon data-icon="inline-start" />Logo hochladen</Button>
          <Button type="button" variant="ghost" size="icon" aria-label="Logoauswahl verwerfen" disabled={disabled} onClick={() => onFileChange(null)}><XIcon /></Button>
        </> : <Button type="button" variant="outline" disabled={blocked} onClick={() => input.current?.click()}>{reference ? "Logo ersetzen" : "Logo auswählen"}</Button>}
      </ItemActions>}
    </Item>
    {readOnly && current && <EditorFooterAction><a className={buttonVariants({ variant: "outline" })} href={current.url} download="Unternehmenslogo">Logo herunterladen</a></EditorFooterAction>}
  </FieldSet>
}
