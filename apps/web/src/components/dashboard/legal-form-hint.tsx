import { Building2Icon, ChevronRightIcon } from "lucide-react"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { useCompanyProfile } from "@/lib/company-setup"
import Link from "@/lib/navigation"
import { useSession } from "@/lib/use-session"

/** Until the owner chooses a legal form; everything keeps working without one. */
export function LegalFormHint({ userId }: { userId: string }) {
  const owner = useSession().data?.user?.role === "owner"
  const { data } = useCompanyProfile(userId)
  if (!owner || !data || data.profiles.length) return null
  return <Item variant="outline" className="flex-nowrap bg-card" render={<Link href="/onboarding" />}>
    <ItemMedia variant="icon"><Building2Icon aria-hidden /></ItemMedia>
    <ItemContent className="min-w-0">
      <ItemTitle>Unternehmensform festlegen</ItemTitle>
      <ItemDescription>{data.suggestion ? `Vorschlag aus deinem Firmennamen: ${data.suggestion.label}.` : "Dann passen Steuern und Abschluss zu deinem Unternehmen."}</ItemDescription>
    </ItemContent>
    <ItemActions><ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden /></ItemActions>
  </Item>
}
