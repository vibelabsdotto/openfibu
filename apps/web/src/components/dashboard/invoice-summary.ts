export type InvoiceSummary = {
  id: string
  number: string
  status: string
  contact_id: string | null
  buyer_name: string | null
  issue_date: string | null
  due_date: string | null
  net_total: number
  remaining: number
  paid_sum: number
  monthly_service: boolean
  payment_request_remaining: number
  recognized_receivable_remaining: number
  items: { article_id: string | null; description: string; line_net: number }[]
}

export const openStatuses = new Set(["final", "sent", "partial", "overdue"])
export const issuedStatuses = new Set([...openStatuses, "paid"])
