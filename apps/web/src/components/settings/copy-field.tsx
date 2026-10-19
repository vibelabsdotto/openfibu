"use client"

import { useState } from "react"
import { CheckIcon, CopyIcon } from "lucide-react"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupTextarea } from "@/components/ui/input-group"
import { toast } from "@/components/ui/toast"

/** Read-only value with a copy button. Selecting the field also works for manual copying. */
export function CopyField({ value, label, id, multiline = false, className }: { value: string; label: string; id?: string; multiline?: boolean; className?: string }) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
    } catch {
      setCopied(false)
      toast.add({ title: "Kopieren nicht möglich", description: "Markiere den Text und kopiere ihn von Hand.", type: "error" })
    }
  }

  return (
    <InputGroup className={className}>
      {multiline ? (
        <InputGroupTextarea
          id={id}
          readOnly
          value={value}
          rows={2}
          aria-label={id ? undefined : label}
          className="min-h-0 font-mono text-xs break-all"
          onFocus={(event) => event.currentTarget.select()}
        />
      ) : (
        <InputGroupInput
          id={id}
          readOnly
          value={value}
          aria-label={id ? undefined : label}
          className="font-mono text-xs"
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
      <InputGroupAddon align="inline-end">
        <InputGroupButton size="icon-xs" aria-label={copied ? "Kopiert" : `${label} kopieren`} onClick={copy}>
          {copied ? <CheckIcon /> : <CopyIcon />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  )
}
