import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { readAnnualYear, yearPath, type AnnualUnsupported, type AnnualYear, type YearKey } from "@/lib/annual-closing"
import {
  latestBookingYear, listClosings, listEvidenceDocuments, readClosing, type ClosingList, type ClosingRecord, type EvidenceDocument,
} from "@/lib/closings"
import { readEBilanz, type EBilanzReportKey, type EBilanzYear } from "@/lib/ebilanz"
import type { ResourceQuery } from "@/lib/resources"

/** The guided closing of a year; without a year the one that is due. */
export const annualYearQuery = (owner: BookkeepingOwner, key: YearKey | null): ResourceQuery<AnnualYear | AnnualUnsupported> => ({
  queryKey: ["closing", owner, key === null ? "/v1/closings/years" : yearPath(key)],
  load: () => readAnnualYear(key),
})
export const ebilanzQuery = (owner: BookkeepingOwner, key: YearKey, report: EBilanzReportKey): ResourceQuery<EBilanzYear> => ({
  queryKey: ["closing", owner, yearPath(key, `/ebilanz/${report}`)],
  load: () => readEBilanz(key, report),
})
export const closingListQuery = (owner: BookkeepingOwner, limit: number): ResourceQuery<ClosingList> => ({
  queryKey: ["closing", owner, `/v1/closings?limit=${limit}`],
  load: (signal) => listClosings(signal, { limit }),
})
/** One finished version with its documents and decisions. */
export const closingQuery = (owner: BookkeepingOwner, id: string): ResourceQuery<ClosingRecord> => ({
  queryKey: ["closing", owner, `/v1/closings/${id}`],
  load: (signal) => readClosing(id, signal),
})
/** Originals that can prove a decision. */
export const evidenceQuery = (owner: BookkeepingOwner): ResourceQuery<EvidenceDocument[]> => ({
  queryKey: ["closing", owner, "evidence", "/v1/documents"],
  load: listEvidenceDocuments,
})
export const latestYearQuery = (owner: BookkeepingOwner): ResourceQuery<number | null> => ({
  queryKey: ["closing", owner, "years", "/v1/bookings/journal?page=1&limit=1"],
  load: latestBookingYear,
})
