-- Dumme DB, Schnitt 1: alle erzwingenden Trigger (Guards, Immutability,
-- No-Truncate) und ihre Trigger-Funktionen werden ersatzlos entfernt.
-- Bewiesen vor dem Schnitt (Dev-Inventur 2026-09-21):
-- - Keine Trigger-Funktion wird von der API aufgerufen (0 Runtime-Calls).
-- - Keine behaltene Funktion ruft eine entfernte Funktion auf.
-- - Keine View, kein CHECK, kein Column-Default referenziert sie.
-- - Audit-Trigger (*_audit, 34 Stk.) bleiben: Sie sind die einzigen
--   Schreiber von audit_events (die API liest nur). Ihr Ersatz ist ein
--   eigenes Design und folgt separat.
-- - Von der API aufgerufene Helper (Snapshots, _valid-Praedikate, Locks,
--   va_-Prozeduren, 30 Stk.) bleiben unangetastet.
-- Konvergent: IF EXISTS + CASCADE (nur Kanten zwischen entfernten Objekten).

--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_masterdata_guard" ON "bank_accounts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_masterdata_guard" ON "categories";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_masterdata_guard" ON "chart_of_accounts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_masterdata_guard" ON "company_details";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_masterdata_guard" ON "contact_addresses";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_masterdata_guard" ON "contact_type_links";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_masterdata_guard" ON "contacts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_masterdata_guard" ON "person_details";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_masterdata_guard" ON "person_roles";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "articles";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "asset_depreciations";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "asset_disposals";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "assets";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "bank_account_links";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "bank_accounts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "bank_sources";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "bank_transactions";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "booking_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "booking_evidence";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "categories";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "chart_of_accounts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "closing_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "closing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "company_details";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "contact_addresses";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "contact_type_links";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "contacts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "filing_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "filing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "invoice_attachments";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "invoice_items";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "invoice_payments";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "invoice_refunds";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "invoice_service_contracts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "invoice_service_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "invoice_templates";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "invoices";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "number_ranges";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "person_details";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "person_roles";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "aaa_workflow_record_guard" ON "reminders";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "accounting_periods_guard" ON "accounting_periods";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "accounting_periods_no_truncate" ON "accounting_periods";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "accounts_asset_disposal_source_guard" ON "chart_of_accounts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "api_tokens_binding_guard" ON "api_tokens";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "asset_depreciations_disposal_guard" ON "asset_depreciations";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "asset_depreciations_guard" ON "asset_depreciations";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "asset_depreciations_link_guard" ON "asset_depreciations";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "asset_depreciations_no_truncate" ON "asset_depreciations";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "asset_disposals_guard" ON "asset_disposals";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "asset_disposals_link_guard" ON "asset_disposals";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "asset_disposals_no_truncate" ON "asset_disposals";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "assets_disposed_parent_guard" ON "assets";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "assets_guard" ON "assets";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "assets_no_truncate" ON "assets";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "audit_events_immutable" ON "audit_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "audit_events_no_truncate" ON "audit_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_account_links_guard" ON "bank_account_links";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_account_links_no_truncate" ON "bank_account_links";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_connections_guard" ON "bank_connections";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_connections_no_truncate" ON "bank_connections";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_sources_guard" ON "bank_sources";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_sources_no_truncate" ON "bank_sources";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_sync_runs_guard" ON "bank_sync_runs";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_sync_runs_no_truncate" ON "bank_sync_runs";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_transactions_evidence_guard" ON "bank_transactions";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_transactions_guard" ON "bank_transactions";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bank_transactions_no_truncate" ON "bank_transactions";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "banking_original_booking_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "banking_original_document_guard" ON "documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "banking_original_link_guard" ON "booking_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_capture_policy_guard" ON "booking_capture_policies";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_capture_policy_no_truncate" ON "booking_capture_policies";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_documents_attachment_guard" ON "booking_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_documents_generated_guard" ON "booking_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_documents_guard" ON "booking_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_documents_no_truncate" ON "booking_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_evidence_attachment_guard" ON "booking_evidence";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_evidence_delete_complete" ON "booking_evidence";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_evidence_document_guard" ON "documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_evidence_generated_guard" ON "booking_evidence";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_evidence_guard" ON "booking_evidence";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_evidence_link_guard" ON "booking_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_evidence_no_truncate" ON "booking_evidence";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "booking_evidence_post_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_asset_disposal_link_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_asset_disposal_source_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_asset_link_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_asset_reversal_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_capital_classification_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_credit_ledger_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_generated_source_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_invoice_cash_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_no_truncate" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_period_lock_write_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_refund_ledger_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_reversal_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_reversal_source_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "bookings_tax_post_guard" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "capital_classification_guard" ON "booking_capital_classifications";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "capital_classification_no_truncate" ON "booking_capital_classifications";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "chart_of_accounts_asset_guard" ON "chart_of_accounts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_documents_immutable" ON "closing_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_documents_no_truncate" ON "closing_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_documents_set" ON "closing_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_documents_valid" ON "closing_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_events_capture_guard" ON "closing_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_events_guard" ON "closing_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_events_immutable" ON "closing_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_events_monthly_guard" ON "closing_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_events_no_truncate" ON "closing_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_records_capture_guard" ON "closing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_records_evidence" ON "closing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_records_guard" ON "closing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_records_immutable" ON "closing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_records_monthly_guard" ON "closing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_records_no_truncate" ON "closing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_records_sources" ON "closing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_sources_complete" ON "closing_sources";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_sources_immutable" ON "closing_sources";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "closing_sources_no_truncate" ON "closing_sources";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "documents_asset_disposal_source_guard" ON "documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "documents_attachment_kind_guard" ON "documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "documents_generated_draft_guard" ON "documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "documents_invoice_attachment_guard" ON "documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "documents_invoice_evidence_guard" ON "documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "filing_events_immutable" ON "filing_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "filing_events_no_truncate" ON "filing_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "filing_events_state" ON "filing_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "filing_records_immutable" ON "filing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "filing_records_no_truncate" ON "filing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "filing_records_source_set" ON "filing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "filing_records_version" ON "filing_records";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "filing_sources_complete" ON "filing_sources";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "filing_sources_immutable" ON "filing_sources";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "filing_sources_no_truncate" ON "filing_sources";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_attachments_guard" ON "invoice_attachments";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_attachments_no_truncate" ON "invoice_attachments";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_corrections_asset_disposal_guard" ON "invoice_corrections";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_corrections_evidence_guard" ON "invoice_corrections";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_corrections_immutable" ON "invoice_corrections";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_corrections_ledger_guard" ON "invoice_corrections";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_corrections_no_truncate" ON "invoice_corrections";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_editor_header_guard" ON "invoices";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_editor_item_guard" ON "invoice_items";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_items_guard" ON "invoice_items";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_items_no_truncate" ON "invoice_items";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_partial_header_guard" ON "invoices";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_partial_item_guard" ON "invoice_items";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_payments_immutable" ON "invoice_payments";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_payments_no_truncate" ON "invoice_payments";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_pending_tax_item_guard" ON "invoice_items";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_pending_tax_items" ON "invoice_items";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_pending_tax_journal" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_pending_tax_payments" ON "invoice_payments";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_pending_tax_relations" ON "invoices";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_refunds_guard" ON "invoice_refunds";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_refunds_immutable" ON "invoice_refunds";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_refunds_ledger_guard" ON "invoice_refunds";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_refunds_no_truncate" ON "invoice_refunds";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_required_header_guard" ON "invoices";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_required_item_guard" ON "invoice_items";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_required_request_guard" ON "invoice_required_field_requests";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_source_template_identity" ON "invoices";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoice_template_identity" ON "invoice_templates";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoices_asset_disposal_source_guard" ON "invoices";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoices_attachment_finalize_guard" ON "invoices";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoices_no_truncate" ON "invoices";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoices_original_guard" ON "invoices";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "invoices_pending_tax_guard" ON "invoices";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "masterdata_no_truncate" ON "bank_accounts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "masterdata_no_truncate" ON "categories";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "masterdata_no_truncate" ON "chart_of_accounts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "masterdata_no_truncate" ON "company_details";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "masterdata_no_truncate" ON "contact_addresses";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "masterdata_no_truncate" ON "contact_type_links";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "masterdata_no_truncate" ON "contacts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "masterdata_no_truncate" ON "person_details";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "masterdata_no_truncate" ON "person_roles";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_account_freeze" ON "chart_of_accounts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_bank_alias_guard" ON "bank_accounts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_bank_claim" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_bank_freeze" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_bank_link_freeze" ON "booking_documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_contract_no_truncate" ON "invoice_service_contracts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_contract_write" ON "invoice_service_contracts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_event_no_truncate" ON "invoice_service_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_event_transition" ON "invoice_service_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_event_write" ON "invoice_service_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_evidence_freeze" ON "documents";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_journal_booking_complete" ON "bookings";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_journal_event_complete" ON "invoice_service_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "monthly_payment_complete" ON "invoice_payments";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "number_ranges_allocation_guard" ON "number_ranges";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "number_ranges_guard" ON "number_ranges";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "number_ranges_no_truncate" ON "number_ranges";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "pending_monthly_contract_relations" ON "invoice_service_contracts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "pending_monthly_event_relations" ON "invoice_service_events";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "pending_tax_attempt_guard" ON "invoice_pending_tax_attempts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "pending_tax_attempt_no_truncate" ON "invoice_pending_tax_attempts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "pending_tax_outcome_guard" ON "invoice_pending_tax_outcomes";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "pending_tax_outcome_no_truncate" ON "invoice_pending_tax_outcomes";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "tax_supplement_attempt_guard" ON "invoice_tax_supplement_attempts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "tax_supplement_attempt_no_truncate" ON "invoice_tax_supplement_attempts";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "tax_supplement_guard" ON "invoice_tax_supplements";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "tax_supplement_no_truncate" ON "invoice_tax_supplements";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "tax_supplement_outcome_guard" ON "invoice_tax_supplement_outcomes";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "tax_supplement_outcome_no_truncate" ON "invoice_tax_supplement_outcomes";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "workflow_removal_guard" ON "workflow_removals";
--> statement-breakpoint
DROP TRIGGER IF EXISTS "workflow_removals_no_truncate" ON "workflow_removals";
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_account_identity_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_depreciation_link_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_depreciation_write_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_disposal_correction_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_disposal_journal_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_disposal_link_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_disposal_source_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_disposal_write_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_disposed_depreciation_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_disposed_parent_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_history_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_journal_link_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "asset_journal_reversal_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "banking_account_link_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "banking_connection_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "banking_import_evidence_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "banking_original_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "banking_run_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "banking_source_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "banking_transaction_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "booking_evidence_document_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "booking_evidence_link_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "booking_evidence_policy_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "booking_evidence_post_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "booking_evidence_write_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "booking_tax_post_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "capital_classification_journal_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "capital_classification_write_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "closing_capture_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "closing_document_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "closing_event_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "closing_evidence_set_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "closing_monthly_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "closing_record_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "closing_source_set_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "filing_event_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "filing_source_set_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "filing_version_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_attachment_document_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_attachment_finalize_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_attachment_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_attachment_kind_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_attachment_not_booking_evidence"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_cash_receipt_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_credit_evidence_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_credit_ledger_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_editor_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_evidence_immutable"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_item_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_original_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_partial_draft_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_pending_tax_delivery_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_pending_tax_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_pending_tax_item_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_pending_tax_relations_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_refund_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_refund_ledger_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_required_fields_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "invoice_template_identity_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_booking_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_document_link_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_generated_document_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_generated_link_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_generated_source_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_number_allocation_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_number_range_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_period_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_period_lock_write_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_reject_mutation"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_reversal_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "journal_reversal_source_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "masterdata_contact_child_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "masterdata_write_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "monthly_service_account_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "monthly_service_bank_alias_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "monthly_service_bank_claim_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "monthly_service_bank_link_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "monthly_service_journal_complete"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "monthly_service_payment_complete"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "monthly_service_source_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "monthly_service_transition_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "monthly_service_write_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "preserve_api_token_binding"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "tax_supplement_delivery_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "tax_supplement_write_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "va_workflow_record_guard"() CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "va_workflow_removal_guard"() CASCADE;
