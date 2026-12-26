import { missingIssuedFiles } from './export-backup';

it('names every issued file that neither the row nor the storage holds', () => {
  expect(
    missingIssuedFiles({
      stored_files: [{ sha256: 'a' }],
      invoices: [
        { id: 'stored', pdf_sha256: 'a', finalized_pdf_b64: null },
        { id: 'old', pdf_sha256: 'b', finalized_pdf_b64: 'JVBERi0=' },
        { id: 'draft', pdf_sha256: null, finalized_pdf_b64: null },
        { id: 'gone', pdf_sha256: 'a', xml_sha256: 'c', finalized_xml: null },
      ],
      donation_receipts: [{ id: 'receipt', pdf_sha256: 'd', pdf_b64: null }],
    }),
  ).toEqual(['invoices gone', 'donation_receipts receipt']);
});
