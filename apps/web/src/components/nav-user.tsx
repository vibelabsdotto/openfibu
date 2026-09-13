"use client"

import { useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { authClient } from "@/lib/auth-client"
import { invalidateBanking } from "@/lib/banking-api"
import type { SessionUser } from "@/lib/server-auth"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  Avatar,
  AvatarFallback,
} from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { ChevronsUpDownIcon, LogOutIcon } from "lucide-react"

export function NavUser({
  user,
}: {
  user: SessionUser
}) {
  const { isMobile } = useSidebar()
  const router = useRouter()
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const initials = user.name.trim().split(/\s+/).map(part => part[0]).slice(0, 2).join("").toUpperCase()

  async function signOut() {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setError(false)
    try {
      invalidateBanking()
      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel("va-banking-session")
        channel.postMessage("invalidate")
        channel.close()
      }
      const result = await authClient.signOut()
      if (result.error || !result.data?.success) throw new Error("Sign-out failed")
      router.replace("/sign-in")
      router.refresh()
    } catch {
      setError(true)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={busy}
            aria-busy={busy}
            render={
              <SidebarMenuButton size="lg" className="aria-expanded:bg-muted" />
            }
          >
            <Avatar>
              <AvatarFallback>{initials}</AvatarFallback>
            </Avatar>
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">{user.name}</span>
              <span className="truncate text-xs">{user.email}</span>
            </div>
            <ChevronsUpDownIcon className="ml-auto" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-fit"
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel className="p-0 font-normal">
                <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                  <Avatar>
                    <AvatarFallback>{initials}</AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium">{user.name}</span>
                    <span className="truncate text-xs">{user.email}</span>
                  </div>
                </div>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem disabled={busy} onClick={signOut}>
                <LogOutIcon />
                Abmelden
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>Abmelden ist gerade nicht möglich. Bitte versuche es erneut.</AlertDescription>
          </Alert>
        )}
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
