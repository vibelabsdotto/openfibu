import { BadRequestException } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DocumentTypeCode,
  Flavor,
  Profile,
  buildXml,
  embedFacturX,
  validateInput,
  validateXsd,
  type FacturXInvoiceInput,
} from '@stackforge-eu/factur-x';
import { formatPlain } from '../money';
import { EMAIL_RE } from '../emails/email-policy';
import {
  isEuReverseCharge,
  isSmallBusiness,
  sellerNumbers,
} from './pdf-invoice-policy';
import {
  assertSmallBusinessScope,
  SMALL_BUSINESS_STATEMENT,
} from './small-business';
import {
  assertEuReverseChargeScope,
  EU_REVERSE_CHARGE_VATEX,
  REVERSE_CHARGE_STATEMENT,
} from './eu-reverse-charge';
import { assertEditorFinalization } from './document-settings';
import {
  accountingReferenceXml,
  lineAllowanceXml,
  xmlInvoiceContent,
} from './e-invoice-content';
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
 * Kategorie S, IBAN-Pflicht). Zusätzlich: EU-Reverse-Charge (Kategorie AE,
 * 0 %, USt-IdNr. beider Parteien, Empfänger in einem anderen EU-Staat). Anders als XRechnung benötigt EN 16931
 * keine Käuferreferenz; freie Zahlungsbedingungen sind ohne Fälligkeit möglich.
 */
export function mapInvoiceToFacturX(
  invoice: InvoiceShape,
): FacturXInvoiceInput {
  // Gleiche Editor-Hülle wie die Finalisierung als ZUGFeRD (echte Grenzen:
  // Fremdwährung, fremdes Steuerregime, 0 %, nicht abbildbare Zahlungsart).
  assertEditorFinalization(invoice, invoice.items, 'zugferd');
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
  // EU reverse charge: category AE with both VAT IDs (BR-AE-02), else
  // domestic standard rate S.
  const reverseCharge = isEuReverseCharge(invoice);
  if (reverseCharge) assertEuReverseChargeScope(invoice, invoice.items);
  // § 34a UStDV: tax-free, category E with the reason in words (BR-E-10).
  const smallBusiness = isSmallBusiness(invoice);
  if (smallBusiness) assertSmallBusinessScope(invoice, invoice.items);
  const category = reverseCharge
    ? ('AE' as const)
    : smallBusiness
      ? ('E' as const)
      : ('S' as const);
  // The scope check above covers customers abroad of a small business.
  if (
    sellerCountry !== 'DE' ||
    (buyerCountry !== 'DE' && !reverseCharge && !smallBusiness)
  ) {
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
  if (
    !EMAIL_RE.test(sellerEmail) ||
    (buyerEmail && !EMAIL_RE.test(buyerEmail))
  ) {
    throw new BadRequestException({ error: 'invalid_invoice_email' });
  }
  const { vat_id: sellerVatId, tax_number: sellerTaxNo } =
    sellerNumbers(seller);
  // Wie im bestehenden CII-Writer dient die bestätigte Nummer auch als
  // Verkäuferkennung BT-29. Eine USt-IdNr. ist dann keine zusätzliche Pflicht.
  if (!sellerVatId && !sellerTaxNo) {
    throw new BadRequestException({ error: 'missing_seller_tax_id' });
  }
  const issue = invoice.issue_date ?? '';
  assertDate(issue, 'issue_date');
  if (invoice.items.length === 0) {
    throw new BadRequestException({ error: 'empty_items' });
  }
  const content = xmlInvoiceContent(
    invoice,
    'zugferd',
    'zugferd_amounts_inconsistent',
  );
  // BT-84 is mandatory only for credit transfers (BR-61).
  const sellerIban =
    content.paymentMeansCode === '58' ? sellerIbanOf(seller) : '';
  const sellerBic = sellerIban
    ? snapStr(seller, 'bic').replace(/[\s]/g, '').toUpperCase()
    : '';

  // Leistungszeitraum: gleiche Fallunterscheidung wie buildXrechnungXml.
  const timingMode = invoice.document_settings?.service_timing?.mode;
  let billingPeriod: FacturXInvoiceInput['billingPeriod'];
  let delivery: FacturXInvoiceInput['delivery'];
  const notes: { content: string }[] = [];
  const english = invoice.document_settings?.language === 'en';
  if (invoice.status === 'draft')
    notes.push({
      content: english
        ? 'DRAFT. Not an issued invoice.'
        : 'ENTWURF. Keine ausgestellte Rechnung.',
    });
  for (const note of content.notes) notes.push({ content: note });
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
    const label = new Intl.DateTimeFormat(english ? 'en-GB' : 'de-DE', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${start}T00:00:00Z`));
    notes.push({
      content: english
        ? `Service month: ${label}. The billing period limits only represent the calendar month in machine-readable form, not exact actual service dates.`
        : `Leistungsmonat: ${label}. Die Grenzen des Abrechnungszeitraums bilden ausschließlich den Kalendermonat maschinell ab, keine taggenauen tatsächlichen Leistungsdaten.`,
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
      (!timingMode || timingMode === 'date' || timingMode === 'issue_date')
    ) {
      assertDate(day, 'delivery_date');
      delivery = { date: day };
    } else if (
      timingMode ||
      !invoice.items.length ||
      invoice.items.some(
        (it) => !it.service_period_start || !it.service_period_end,
      )
    ) {
      throw new BadRequestException({ error: 'missing_delivery_date' });
    }
    if (timingMode === 'issue_date') {
      notes.push({
        content: english
          ? 'Date of supply equals invoice date. This date does not confirm completion of the service.'
          : 'Leistungsdatum entspricht Rechnungsdatum. Diese Datumsangabe bestätigt keinen Leistungsabschluss.',
      });
    }
  }

  const lines: FacturXInvoiceInput['lines'] = invoice.items.map((it, index) => {
    // Die Bibliothek hat keine Positionszeiträume und keine Positionsrabatte
    // (BG-27) im Input-Modell. Beide werden unten XSD-geprüft ins CII ergänzt.
    linePeriodXml(it);
    const rate = Number(it.tax_rate);
    if (!Number.isFinite(rate)) {
      throw new BadRequestException({ error: 'bad_tax_rate' });
    }
    if (category === 'S') vatCategoryOf(rate);
    const qty = String(it.quantity).trim();
    if (!qty || !Number.isFinite(Number(qty))) {
      throw new BadRequestException({ error: 'bad_quantity' });
    }
    const line = content.lines[index];
    return {
      id: String(it.position),
      name: line.name,
      ...(line.description ? { description: line.description } : {}),
      quantity: Number(qty),
      unitCode: unitCodeOf(it.unit),
      unitPrice: Number(formatPlain(completeAmount(it.net_price), 4)),
      lineTotal: Number(formatPlain(line.lineNet)),
      vatCategoryCode: category,
      vatRatePercent: rate,
    };
  });

  const vatBreakdown = content.groups.map((group) => ({
    categoryCode: category,
    ratePercent: group.rate,
    taxableAmount: Number(formatPlain(group.net)),
    taxAmount: Number(formatPlain(group.tax)),
    ...(reverseCharge
      ? {
          exemptionReason: REVERSE_CHARGE_STATEMENT,
          exemptionReasonCode: EU_REVERSE_CHARGE_VATEX,
        }
      : {}),
    ...(smallBusiness
      ? {
          exemptionReason:
            invoice.document_settings?.tax_exemption_reason?.trim() ||
            SMALL_BUSINESS_STATEMENT,
        }
      : {}),
  }));

  const paid = Number(invoice.paid_sum ?? 0);
  if (!Number.isSafeInteger(paid) || paid < 0 || paid > content.grandTotal)
    throw new BadRequestException({ error: 'zugferd_prepayment_invalid' });
  const paidEur = Number(formatPlain(paid));
  const due = Number(formatPlain(content.grandTotal - paid));
  const buyerRef = buyerReferenceOf(buyer);
  if (invoice.due_date) assertDate(invoice.due_date, 'due_date');
  const termsDescription = content.termsText;
  if (due > 0 && !invoice.due_date && !termsDescription)
    throw new BadRequestException({ error: 'missing_payment_terms' });
  const buyerExtra = snapStr(buyer, 'address_extra');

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
      id: sellerVatId || sellerTaxNo,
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
      // BG-6: Ansprechperson der Rechnung, sonst der Verkäufer selbst.
      contact: {
        name: content.contactPerson ?? sellerName,
        email: sellerEmail,
        phone: sellerPhone,
      },
      electronicAddress: { value: sellerEmail, schemeID: 'EM' },
    },
    buyer: {
      name: buyerName,
      address: {
        line1: buyerStreet,
        ...(buyerExtra ? { line2: buyerExtra } : {}),
        city: buyerCity,
        postalCode: buyerZip,
        country: buyerCountry,
      },
      ...(reverseCharge
        ? {
            taxRegistrations: [
              { id: snapStr(buyer, 'tax_id'), schemeId: 'VA' as const },
            ],
          }
        : {}),
      ...(buyerEmail
        ? {
            contact: { name: buyerName, email: buyerEmail },
            electronicAddress: { value: buyerEmail, schemeID: 'EM' },
          }
        : {}),
    },
    lines,
    ...(content.documentAllowances.length
      ? {
          allowancesCharges: content.documentAllowances.map((allowance) => ({
            isCharge: false,
            amount: Number(formatPlain(allowance.amount)),
            reasonCode: '95',
            reason: allowance.reason,
            vatCategoryCode: category,
            vatRatePercent: allowance.rate,
          })),
        }
      : {}),
    totals: {
      lineTotal: Number(formatPlain(content.lineTotal)),
      ...(content.allowanceTotal
        ? { allowanceTotal: Number(formatPlain(content.allowanceTotal)) }
        : {}),
      taxBasisTotal: Number(formatPlain(content.taxBasisTotal)),
      taxTotal: Number(formatPlain(content.taxTotal)),
      grandTotal: Number(formatPlain(content.grandTotal)),
      ...(paid > 0 ? { prepaidAmount: paidEur } : {}),
      duePayableAmount: due,
      currency: 'EUR',
    },
    vatBreakdown,
    payment: {
      meansCode: content.paymentMeansCode,
      ...(sellerIban ? { iban: sellerIban } : {}),
      ...(sellerBic ? { bic: sellerBic } : {}),
      ...(invoice.due_date ? { dueDate: invoice.due_date } : {}),
      ...(termsDescription ? { termsDescription } : {}),
    },
    ...(invoice.correction_of
      ? {
          references: [
            { type: 'preceding' as const, id: invoice.correction_of.number },
          ],
        }
      : {}),
    ...(billingPeriod ? { billingPeriod } : {}),
    ...(delivery ? { delivery } : {}),
  };
  return input;
}

function linePeriodXml(item: InvoiceShape['items'][number]): string {
  const start = item.service_period_start;
  const end = item.service_period_end;
  if (start == null && end == null) return '';
  assertDate(start, 'service_period_start');
  assertDate(end, 'service_period_end');
  if (start! > end!)
    throw new BadRequestException({ error: 'invalid_service_period' });
  return `<ram:BillingSpecifiedPeriod><ram:StartDateTime><udt:DateTimeString format="102">${start!.replaceAll('-', '')}</udt:DateTimeString></ram:StartDateTime><ram:EndDateTime><udt:DateTimeString format="102">${end!.replaceAll('-', '')}</udt:DateTimeString></ram:EndDateTime></ram:BillingSpecifiedPeriod>`;
}

/**
 * Adapter für die gepinnte Bibliothek 1.4.1: Sie rundet BT-146 auf Cent,
 * kennt keine Positionszeiträume und ergänzt ohne Lieferdatum das
 * Rechnungsdatum als tatsächliche Lieferung. Nie solche Ersatzwerte archivieren.
 * Ausschließlich selbst erzeugtes XML wird angepasst, kein fremdes XML.
 */
function buildCiiXml(
  invoice: InvoiceShape,
  input: FacturXInvoiceInput,
): string {
  const linePeriods = invoice.items.map(linePeriodXml);
  const content = xmlInvoiceContent(
    invoice,
    'zugferd',
    'zugferd_amounts_inconsistent',
  );
  const validation = validateInput(input, ZUGFERD_PROFILE, Flavor.ZUGFERD);
  const errors = validation.errors.filter(
    (error) =>
      !(
        error.field === 'delivery.date' &&
        error.message ===
          'Provide delivery.date or billingPeriod (BR-FX-EN-04).' &&
        linePeriods.length > 0 &&
        linePeriods.every(Boolean)
      ),
  );
  if (errors.length)
    throw new BadRequestException({
      error: 'zugferd_input_invalid',
      details: errors.slice(0, 5).map((error) => error.message),
    });
  let xml = buildXml(input, ZUGFERD_PROFILE, Flavor.ZUGFERD);
  let index = 0;
  xml = xml.replace(
    /<ram:IncludedSupplyChainTradeLineItem>[\s\S]*?<\/ram:IncludedSupplyChainTradeLineItem>/g,
    (line) => {
      const item = invoice.items[index];
      if (
        !item ||
        !line.includes('<ram:NetPriceProductTradePrice><ram:ChargeAmount>')
      )
        throw new Error('Unexpected Factur-X line serialization');
      const allowance = lineAllowanceXml(content.lines[index].allowance);
      const period = linePeriods[index++];
      return line
        .replace(
          /(<ram:NetPriceProductTradePrice><ram:ChargeAmount>)[^<]*(<\/ram:ChargeAmount>)/,
          (_match, open: string, close: string) =>
            `${open}${formatPlain(completeAmount(item.net_price), 4)}${close}`,
        )
        .replace(
          '<ram:SpecifiedTradeSettlementLineMonetarySummation>',
          `${period}${allowance}<ram:SpecifiedTradeSettlementLineMonetarySummation>`,
        );
    },
  );
  if (index !== invoice.items.length)
    throw new Error('Unexpected Factur-X line count');
  const accounting = accountingReferenceXml(content.accountingReference);
  if (accounting) {
    if (xml.split('</ram:ApplicableHeaderTradeSettlement>').length !== 2)
      throw new Error('Unexpected Factur-X settlement serialization');
    xml = xml.replace(
      '</ram:ApplicableHeaderTradeSettlement>',
      `${accounting}</ram:ApplicableHeaderTradeSettlement>`,
    );
  }
  if (!input.delivery?.date)
    xml = xml.replace(
      /<ram:ActualDeliverySupplyChainEvent>[\s\S]*?<\/ram:ActualDeliverySupplyChainEvent>/,
      '',
    );
  return xml;
}

/** Reines ZUGFeRD-CII-XML, mit derselben Abbildung wie im Hybrid-PDF. */
export function buildZugferdXml(invoice: InvoiceShape): string {
  return buildCiiXml(invoice, mapInvoiceToFacturX(invoice));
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
  const xml = buildZugferdXml(invoice);
  // Die Bibliothek wirft bei negativem Input/XSD sonst einen generischen
  // Error, bevor ihr Rückgabewert geprüft werden könnte.
  const xsd = await validateXsd(xml, ZUGFERD_PROFILE);
  if (!xsd.valid)
    throw new BadRequestException({
      error: 'zugferd_xsd_invalid',
      details: xsd.errors.slice(0, 5).map((error) => error.message),
    });
  const result = await embedFacturX({
    pdf: plainPdf,
    xml,
    profile: ZUGFERD_PROFILE,
    flavor: Flavor.ZUGFERD,
    validateBeforeEmbed: false,
    validateXsd: false,
    addPdfA3Metadata: true,
    afRelationship: 'Alternative',
    unembeddedFonts: 'throw',
    rgbIccProfile: iccProfileBytes(),
  });

  return { pdf: Buffer.from(result.pdf), xml: result.xml };
}
