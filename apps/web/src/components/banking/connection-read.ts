import { bankingRequest, currentBankingOwner, type BankConnection, type BankingOwner } from "@/lib/banking-api"
import { confirmedRead } from "@/lib/session-check"

export async function readConnection(id: string, owner: BankingOwner, signal: AbortSignal) {
  const saved = await confirmedRead(
    bankingRequest<BankConnection>(`/v1/banking/connections/${encodeURIComponent(id)}`, { signal }),
    currentBankingOwner(owner.userId, owner, signal),
  )
  signal.throwIfAborted()
  if (saved.id !== id) throw new Error("Der Bankzugang konnte nicht bestätigt werden.")
  return saved
}
