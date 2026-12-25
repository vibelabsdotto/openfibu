import { invoiceError, type InvoiceOwner } from "@/lib/invoice-api"
import { invoiceList } from "@/lib/queries"
import { useResourceQuery } from "@/lib/resources"

export function useInvoiceList(path: string, revision: number, owner: InvoiceOwner) {
  return useResourceQuery(invoiceList(path, owner), invoiceError, { revision })
}
