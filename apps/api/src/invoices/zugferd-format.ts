import { BadRequestException } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DocumentTypeCode,
  Flavor,
  Profile,
  buildXml,
  embedFacturX,
  type FacturXInvoiceInput,
} from '@stackforge-eu/factur-x';
import { formatPlain, roundMinor, taxFromNet } from '../money';
import { EMAIL_RE } from '../emails/email-policy';
import { sellerNumbers } from './pdf-invoice-policy';
import { assertEditorFinalization } from './document-settings';
// Laufzeit-Import aus dem Service: ausschließlich aufgeschobene Nutzung
// (Funktionsaufrufe zur Laufzeit, keine Modul-Top-Level-Auswertung), daher
// auch bei zirkulärem require service↔zugferd-format sicher.
import {
  assertDate,
  buyerReferenceOf,
  completeAmount,
  countryCodeOf,
  sellerIbanOf,
  snapStr,
  unitCodeOf,
  vatCategoryOf,
  type InvoiceShape,
} from './invoices.service';

/** Unterstütztes ZUGFeRD-Profil: EN 16931 (COMFORT). */
export const ZUGFERD_PROFILE = Profile.EN16931;

function iccProfileBytes(): Buffer {
  const candidates = [
    join(__dirname, '..', '..', 'assets', 'icc', 'srgb-v2-micro.icc'),
    join(__dirname, '..', '..', '..', 'assets', 'icc', 'srgb-v2-micro.icc'),
  ];
  for (const file of candidates) {
    if (existsSync(file)) return readFileSync(file);
  }
  throw new Error('icc profile asset missing (apps/api/assets/icc)');
}

/**
 * InvoiceShape → Factur-X-Lib-Input. Spiegelt bewusst dieselbe
 * unterstützte-Fälle-Hülle wie buildXrechnungXml (inländisch DE, 7/19 %,
 * Kategorie S, IBAN-Pflicht): Eine Rechnung, die als XRechnung taugt,
 * taugt auch als ZUGFeRD EN 16931 — und umgekehrt.
 */
export function mapInvoiceToFacturX(invoice: InvoiceShape): FacturXInvoiceInput {
  // Gleiche Editor-Hülle wie XML-Finalisierung (keine Discounts,
  // keine Fremdwährung, kein fremdes Steuerregime).
  assertEditorFinalization(invoice, invoice.items, 'xrechnung');
  if ((invoice.document_type ?? 'invoice') !== 'invoice') {
    throw new BadRequestException({ error: 'zugferd_invoice_only' });
  }
  const seller = invoice.seller_snapshot;
  const buyer = invoice.buyer_snapshot;
  const sellerName =
    snapStr(seller, 'company', 'name') || snapStr(seller, 'name');
  const buyerName = snapStr(buyer, 'company', 'name') || snapStr(buyer, 'name');
  if (!sellerName) throw new BadRequestException({ error: 'missing_seller' });
  if (!buyerName) throw new BadRequestException({ error: 'missing_buyer' });
  const sellerStreet = snapStr(seller, 'street');
  const sellerZip = snapStr(seller, 'zip', 'postal_code');
  const sellerCity = snapStr(seller, 'city');
  const buyerStreet = snapStr(buyer, 'street');
  const buyerZip = snapStr(buyer, 'zip', 'postal_code');
  const buyerCity = snapStr(buyer, 'city');
  if (!sellerStreet || !sellerZip || !sellerCity) {
    throw new BadRequestException({ error: 'missing_seller_address' });
  }
  if (!buyerStreet || !buyerZip || !buyerCity) {
    throw new BadRequestException({ error: 'missing_buyer_address' });
  }
  const sellerCountry = countryCodeOf(seller, 'seller');
  const buyerCountry = countryCodeOf(buyer, 'buyer');
  if (sellerCountry !== 'DE' || buyerCountry !== 'DE') {
    throw new BadRequestException({
      error: 'unsupported_cross_border_tax_case',
    });
  }
  const sellerEmail = snapStr(seller, 'email');
  if (!sellerEmail) {
    throw new BadRequestException({ error: 'missing_seller_email' });
  }
  const sellerPhone = snapStr(seller, 'phone', 'tel', 'telefon');
  if (!sellerPhone) {
    throw new BadRequestException({ error: 'missing_seller_phone' });
  }
  const buyerEmail = snapStr(buyer, 'email');
  if (!EMAIL_RE.test(sellerEmail) || !EMAIL_RE.test(buyerEmail)) {
    throw new BadRequestException({ error: 'invalid_invoice_email' });
  }
  const { vat_id: sellerVatId, tax_number: sellerTaxNo } =
    sellerNumbers(seller);
  // BR-CO-26 (EN 16931, Pflicht): Seller identifier (BT-29), legal
  // registration (BT-30) und/oder VAT identifier (BT-31). Die deutsche
  // Steuernummer (BT-32) allein genügt nicht — ohne USt-Id fail-closed.
  if (!sellerVatId) {
    throw new BadRequestException({ error: 'missing_seller_vat_id' });
  }
  const sellerIban = sellerIbanOf(seller);
  const sellerBic = snapStr(seller, 'bic').replace(/[\s]/g, '').toUpperCase();
  const issue = invoice.issue_date ?? '';
  assertDate(issue, 'issue_date');
  if (invoice.items.length === 0) {
    throw new BadRequestException({ error: 'empty_items' });
  }

  // Leistungszeitraum: gleiche Fallunterscheidung wie buildXrechnungXml.
  const timingMode = invoice.document_settings?.service_timing?.mode;
  let billingPeriod: FacturXInvoiceInput['billingPeriod'];
  let delivery: FacturXInvoiceInput['delivery'];
  const notes: { content: string }[] = [];
  if (timingMode === 'month') {
    const month = invoice.document_settings?.service_timing?.month;
    if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new BadRequestException({ error: 'invalid_performance_month' });
    }
    const start = `${month}-01`;
    const last = new Date(`${start}T00:00:00Z`);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    billingPeriod = {
      startDate: start,
      endDate: last.toISOString().slice(0, 10),
    };
    const label = new Intl.DateTimeFormat('de-DE', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${start}T00:00:00Z`));
    notes.push({
      content: `Leistungsmonat: ${label}. Die Grenzen des Abrechnungszeitraums bilden ausschließlich den Kalendermonat maschinell ab, keine taggenauen tatsächlichen Leistungsdaten.`,
    });
  } else if (
    timingMode === 'range' ||
    (!timingMode &&
      (invoice.service_period_start != null ||
        invoice.service_period_end != null))
  ) {
    assertDate(invoice.service_period_start, 'service_period_start');
    assertDate(invoice.service_period_end, 'service_period_end');
    if (invoice.service_period_start! > invoice.service_period_end!) {
      throw new BadRequestException({ error: 'invalid_service_period' });
    }
    billingPeriod = {
      startDate: invoice.service_period_start!,
      endDate: invoice.service_period_end!,
    };
  } else {
    const day =
      timingMode === 'issue_date' ? invoice.issue_date : invoice.delivery_date;
    if (
      day &&
      /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      !(timingMode && timingMode !== 'issue_date')
    ) {
      delivery = { date: day };
    } else if (
      timingMode ||
      !invoice.items.length ||
      invoice.items.some((it) => !it.service_period_start || !it.service_period_end)
    ) {
      throw new BadRequestException({ error: 'missing_delivery_date' });
    }
    if (timingMode === 'issue_date') {
      notes.push({
        content:
          'Leistungsdatum entspricht Rechnungsdatum. Diese Datumsangabe bestätigt keinen Leistungsabschluss.',
      });
    }
  }

  const lines: FacturXInvoiceInput['lines'] = invoice.items.map((it) => {
    const rate = Number(it.tax_rate);
    if (!Number.isFinite(rate)) {
      throw new BadRequestException({ error: 'bad_tax_rate' });
    }
    vatCategoryOf(rate);
    const qty = String(it.quantity).trim();
    if (!qty || !Number.isFinite(Number(qty))) {
      throw new BadRequestException({ error: 'bad_quantity' });
    }
    return {
      id: String(it.position),
      name: it.description,
      description: it.description,
      quantity: Number(qty),
      unitCode: unitCodeOf(it.unit),
      unitPrice: Number(formatPlain(completeAmount(it.net_price), 4)),
      lineTotal: Number(formatPlain(completeAmount(it.line_net))),
      vatCategoryCode: 'S' as const,
      vatRatePercent: rate,
    };
  });

  // Steueraufschlüsselung je Satz, gleiche Rundung wie buildXrechnungXml.
  const byRate = new Map<number, { net: number; tax: number }>();
  for (const it of invoice.items) {
    const rate = Number(it.tax_rate);
    const agg = byRate.get(rate) ?? { net: 0, tax: 0 };
    agg.net += completeAmount(it.line_net);
    agg.tax = roundMinor(taxFromNet(agg.net, rate), 2);
    byRate.set(rate, agg);
  }
  const vatBreakdown = [...byRate.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rate, v]) => ({
      categoryCode: 'S' as const,
      ratePercent: rate,
      taxableAmount: Number(formatPlain(v.net)),
      taxAmount: Number(formatPlain(v.tax)),
    }));

  const net = Number(formatPlain(completeAmount(invoice.net_total)));
  const tax = Number(formatPlain(completeAmount(invoice.tax_total)));
  const gross = Number(formatPlain(completeAmount(invoice.gross_total)));
  const paid = Math.max(0, Math.round(Number(invoice.paid_sum ?? 0)));
  const paidEur = Number(formatPlain(paid));
  const due = Math.max(0, Math.round((gross - paidEur) * 100) / 100);
  const buyerRef = buyerReferenceOf(buyer);

  const input: FacturXInvoiceInput = {
    document: {
      id: invoice.number,
      issueDate: issue,
      typeCode: invoice.correction_of
        ? DocumentTypeCode.CREDIT_NOTE
        : DocumentTypeCode.COMMERCIAL_INVOICE,
      ...(invoice.due_date ? { dueDate: invoice.due_date } : {}),
      ...(buyerRef ? { buyerReference: buyerRef } : {}),
      ...(notes.length ? { notes } : {}),
    },
    seller: {
      name: sellerName,
      address: {
        line1: sellerStreet,
        city: sellerCity,
        postalCode: sellerZip,
        country: sellerCountry,
      },
      taxRegistrations: [
        ...(sellerVatId ? [{ id: sellerVatId, schemeId: 'VA' as const }] : []),
        ...(sellerTaxNo ? [{ id: sellerTaxNo, schemeId: 'FC' as const }] : []),
      ],
      contact: { name: sellerName, email: sellerEmail, phone: sellerPhone },
    },
    buyer: {
      name: buyerName,
      address: {
        line1: buyerStreet,
        city: buyerCity,
        postalCode: buyerZip,
        country: buyerCountry,
      },
      contact: { name: buyerName, email: buyerEmail },
    },
    lines,
    totals: {
      lineTotal: net,
      taxBasisTotal: net,
      taxTotal: tax,
      grandTotal: gross,
      ...(paid > 0 ? { prepaidAmount: paidEur } : {}),
      duePayableAmount: due,
      currency: 'EUR',
    },
    vatBreakdown,
    payment: {
      meansCode: '58',
      iban: sellerIban,
      ...(sellerBic ? { bic: sellerBic } : {}),
      ...(/^\d{4}-\d{2}-\d{2}$/.test(invoice.due_date ?? '') && !paid
        ? { dueDate: invoice.due_date! }
        : {}),
    },
    ...(billingPeriod ? { billingPeriod } : {}),
    ...(delivery ? { delivery } : {}),
  };
  return input;
}

/** Reines ZUGFeRD-CII-XML (Entwurfsvorschau, Debugging). */
export function buildZugferdXml(invoice: InvoiceShape): string {
  const input = mapInvoiceToFacturX(invoice);
  return buildXml(input, ZUGFERD_PROFILE, Flavor.ZUGFERD);
}

export interface ZugferdHybrid {
  pdf: Buffer;
  xml: string;
}

/**
 * Hybrid-PDF aus eigenem Layout-PDF + ZUGFeRD-XML: Einbettung als
 * factur-x.xml mit AF-Relationship, XMP und PDF/A-3-Output-Intent.
 * Eingebettete Fonts werden hart geprüft (unembeddedFonts: throw) —
 * das Layout-PDF muss sie mitbringen.
 */
export async function buildZugferdHybrid(
  invoice: InvoiceShape,
  plainPdf: Buffer,
): Promise<ZugferdHybrid> {
  const input = mapInvoiceToFacturX(invoice);
  const result = await embedFacturX({
    pdf: plainPdf,
    input,
    profile: ZUGFERD_PROFILE,
    flavor: Flavor.ZUGFERD,
    validateBeforeEmbed: true,
    validateXsd: true,
    unembeddedFonts: 'throw',
    rgbIccProfile: iccProfileBytes(),
  });
  if (!result.validation?.valid) {
    throw new BadRequestException({
      error: 'zugferd_input_invalid',
      details: (result.validation?.errors ?? [])
        .slice(0, 5)
        .map((e) => e.message ?? String(e)),
    });
  }
  if (!result.xsdValidation?.valid) {
    throw new BadRequestException({
      error: 'zugferd_xsd_invalid',
      details: (result.xsdValidation?.errors ?? [])
        .slice(0, 5)
        .map((e) => e.message ?? String(e)),
    });
  }
  return { pdf: Buffer.from(result.pdf), xml: result.xml };
}
