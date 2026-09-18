"use client"

import Image from "next/image"
import { useEffect, useState } from "react"
import { UploadIcon, XIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { companyDataError, readCompanyLogo, type CompanyDataOwner } from "@/lib/company-data-api"
import type { Contact } from "@/lib/company-data"
import { EditorFooterAction } from "./editor-shell"

export function EditorLogo({ contact, owner, disabled, dirty, file, onFileChange, onUpload, readOnly = false }: {
  contact?: Contact; owner: CompanyDataOwner; disabled: boolean; dirty: boolean; file: File | null
  onFileChange: (file: File | null) => void; onUpload: () => void; readOnly?: boolean
}) {
  const [preview, setPreview] = useState<{ url: string; id: string; reference: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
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
  return <FieldSet disabled={!readOnly && disabled}>
    <FieldLegend>Unternehmenslogo</FieldLegend>
    {preview && preview.id === id && preview.reference === reference && <Image src={preview.url} alt={`Gespeichertes Logo von ${contact?.display_name ?? "Unternehmen"}`} width={240} height={120} unoptimized className="h-30 w-full max-w-60 object-contain object-left" />}
    {error && <Alert><AlertTitle>Logo nicht geladen</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {readOnly ? (preview && preview.id === id && preview.reference === reference && <EditorFooterAction><a className={buttonVariants({ variant: "outline" })} href={preview.url} download="Unternehmenslogo">Logo herunterladen</a></EditorFooterAction>) : !canUpload ? <FieldDescription>{!contact ? "Das eigene Unternehmen zuerst speichern. Danach kann hier ein Logo hochgeladen werden." : "Ein Logo kann nur für ein eigenes Unternehmen hochgeladen werden."}</FieldDescription> : <>
      <Field data-disabled={disabled || dirty}>
        <FieldLabel htmlFor="company-logo-file">PNG oder JPEG auswählen</FieldLabel>
        <Input id="company-logo-file" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" disabled={disabled || dirty} onChange={(event) => { onFileChange(event.target.files?.[0] ?? null); event.target.value = "" }} />
        <FieldDescription>Max. 2 MB, 2048 × 2048 Pixel, 4 Millionen Pixel. {dirty ? "Bitte zuerst die geänderten Unternehmensangaben speichern." : ""}</FieldDescription>
      </Field>
      {file && <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 break-all text-sm">{file.name}</span>
        <Button type="button" variant="ghost" size="icon" aria-label="Logoauswahl entfernen" disabled={disabled} onClick={() => onFileChange(null)}><XIcon /></Button>
        <EditorFooterAction><Button type="button" variant="outline" disabled={disabled || dirty} onClick={onUpload}><UploadIcon data-icon="inline-start" />Logo speichern</Button></EditorFooterAction>
      </div>}
    </>}
  </FieldSet>
}
