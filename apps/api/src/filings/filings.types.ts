import type { UstvaSums } from '../common/tax';
import type { UstvaOfficialForm } from '../ustva/official-form-2026';

export interface FilingEvent {
  id: string;
  tenant_id: string;
  filing_id: string;
  type: 'submitted' | 'accepted' | 'rejected';
  document_id: string;
  document_sha256: string;
  document_bytes: number;
  reference: string;
  note: string;
  created_by: string;
  created_at: string;
}
export interface FilingRecord {
  id: string;
  tenant_id: string;
  kind: 'ustva';
  period: string;
  method: 'soll' | 'ist';
  version: number;
  replaces_id: string | null;
  reason: string;
  created_by: string;
  created_at: string;
  snapshot: UstvaSums;
  snapshot_hash: string;
  /** Derived on read from the stored snapshot; never stored or hashed. */
  official_form: UstvaOfficialForm | null;
  source_booking_ids: string[];
  status: 'prepared' | FilingEvent['type'];
  external_acceptance_verified: false;
  events: FilingEvent[];
}
