/** Format hints and best-effort field extraction only. The regex scanner
 * does not establish XML well-formedness, namespaces, EN16931 or XRechnung
 * conformity. Original bytes are kept even when validation is unavailable.
 * ZUGFeRD attachment extraction and an independent validator are not wired.
 */
import { readDocumentOriginal } from './document-storage';
import {
  assertUploadAllowed,
  sha256Hex,
  type MagicSniff,
} from './upload-rules';

export interface XmlText {
  path: string;
  text: string;
}

export interface XmlScanResult {
  ok: boolean;
  rootName: string;
  texts: XmlText[];
  error: string | null;
}

export interface XrechnungBt {
  /** 'ubl' oder 'cii'. */
  standard: 'ubl' | 'cii';
  /** BT-1 Rechnungsnummer. */
  number: string;
  /** BT-2 Rechnungsdatum (sofort, nicht normalisiert). */
  issue_date: string;
  /** BT-115 Gesamtbetrag (zahlbar). */
  payable_amount: string;
  /** BT-27 Lieferant/Verkäufer-Name. */
  seller_name: string;
}

export interface UploadAnalysis {
  bytes: number;
  mime: string;
  sniffed: string;
  sha256: string;
  original_format: string;
  extracted: XrechnungBt | null;
  /** null = kein XML; sonst Wohlgeformtheit des XML. */
  well_formed_xml: boolean | null;
  xml_error: string | null;
  validation: { status: 'not_validated'; validator: null; reason: string };
}

/**
 * Minimaler XML-Scanner (keine Dependencies): Tag-Balance + einfache
 * Attribut-Toleranz. Liefert Elementpfad → innerText (nur Blattknoten
 * werden zuverlässig gemappt; für BT-Felder ausreichend).
 */
export function scanXml(xml: string): XmlScanResult {
  const trimmed = xml.trim();
  if (!trimmed.startsWith('<')) {
    return {
      ok: false,
      rootName: '',
      texts: [],
      error: 'Kein XML: Inhalt beginnt nicht mit <.',
    };
  }
  const withoutDecl = trimmed
    .replace(/^<\?xml[\s\S]*?\?>/, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const tagRe = /<(\/?)([A-Za-z_][\w.:-]*)((?:"[^"]*"|'[^']*'|[^>])*?)(\/?)>/g;
  const stack: string[] = [];
  const texts: XmlText[] = [];
  let lastTextPos = 0;
  let rootName = '';
  let closedRoot = false;
  let extraRoot = false;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(withoutDecl)) !== null) {
    const [full, closing, rawName, , selfClose] = match;
    const textBetween = withoutDecl.slice(lastTextPos, match.index).trim();
    if (textBetween && stack.length > 0) {
      texts.push({ path: `${stack.join('/')}`, text: decodeXml(textBetween) });
    }
    lastTextPos = match.index + full.length;
    if (closing) {
      const open = stack.pop();
      const name = localTag(rawName);
      const openLocal = open ? localTag(open) : '';
      if (openLocal !== name) {
        return {
          ok: false,
          rootName,
          texts,
          error: `XML nicht wohlgeformt: Endtag </${rawName}> passt nicht zu <${open ?? 'nichts'}>.`,
        };
      }
      if (stack.length === 0) closedRoot = true;
      continue;
    }
    if (!rootName) {
      rootName = rawName;
    } else if (closedRoot) {
      extraRoot = true;
    }
    if (!selfClose) {
      stack.push(rawName);
    }
  }
  if (stack.length > 0) {
    return {
      ok: false,
      rootName,
      texts,
      error: `XML nicht wohlgeformt: ungeschlossene Elemente (${stack.join(', ')}).`,
    };
  }
  if (closedRoot && extraRoot) {
    return {
      ok: false,
      rootName,
      texts,
      error: 'XML nicht wohlgeformt: mehrere Wurzelelemente.',
    };
  }
  return { ok: true, rootName, texts, error: null };
}

function localTag(raw: string): string {
  const idx = raw.indexOf(':');
  return idx === -1 ? raw : raw.slice(idx + 1);
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * BT-Grundfelder aus gescanntem XML extrahieren (UBL oder CII).
 * Liefert null, wenn das XML keine Rechnung ist.
 */
export function extractXrechnungBt(scan: XmlScanResult): XrechnungBt | null {
  if (!scan.ok) return null;
  const root = localTag(scan.rootName);
  if (root !== 'Invoice' && root !== 'CrossIndustryInvoice') {
    return null;
  }
  const map = new Map<string, string>();
  for (const t of scan.texts) {
    if (!map.has(t.path)) map.set(t.path, t.text);
  }
  const isCii = root === 'CrossIndustryInvoice';
  const localPath = (path: string): string =>
    path.split('/').map(localTag).join('/');
  const pick = (names: string[]): string | undefined => {
    for (const [path, text] of map) {
      const lp = localPath(path);
      for (const name of names) {
        if (lp === name || lp.endsWith(`/${name}`)) return text;
      }
    }
    return undefined;
  };
  const standard: 'ubl' | 'cii' = isCii ? 'cii' : 'ubl';
  // BT-1: Rechnungsnummer (UBL Invoice/cbc:ID; CII ExchangedDocument/ram:ID).
  // Der CII-Kontext davor enthält eigene IDs für Profil und Regelwerk.
  const number = pick([isCii ? 'ExchangedDocument/ID' : 'Invoice/ID']);
  // BT-2: Rechnungsdatum.
  const issueDate = pick(
    isCii ? ['IssueDateTime/DateTimeString'] : ['IssueDate'],
  );
  // BT-115: Gesamtbetrag (zahlbar), ohne Angabe der Bruttobetrag.
  const payable = isCii
    ? (pick(['DuePayableAmount']) ?? pick(['GrandTotalAmount']))
    : pick(['LegalMonetaryTotal/PayableAmount', 'PayableAmount']);
  // BT-27: Lieferant (Verkäufer-Name).
  const seller = pick(isCii ? ['SellerTradeParty/Name'] : ['PartyName/Name']);
  if (!number || !payable) return null;
  return {
    standard,
    number,
    issue_date: issueDate ?? '',
    payable_amount: payable,
    seller_name: seller ?? '',
  };
}

/** ZUGFeRD-Heuristik (P1-05): PDF mit /AF (Attached Files) + xmp-Metadaten. */
export function looksLikeZugferdPdf(bytes: Buffer): boolean {
  const head = bytes
    .subarray(0, Math.min(bytes.length, 1024 * 1024))
    .toString('latin1');
  if (!head.startsWith('%PDF-')) return false;
  return head.includes('/AF') && head.includes('xmp');
}

const ORIGINAL_FORMAT_BY_SNIFF: Record<string, string> = {
  pdf: 'pdf',
  xml: 'xml',
  zip: 'zip',
  jpeg: 'jpeg',
  png: 'png',
  txt: 'txt',
};

export interface UploadFileInfo {
  filename: string;
  path: string;
}

export interface UploadAnalysisInput extends UploadFileInfo {
  bytes?: number;
}

/**
 * Komplette Upload-Analyse: Format erkennen, sha256, bei XML
 * Wohlgeformtheit + BT-Grundfelder. Wirft UploadRejectionError bei
 * nicht erlaubtem Inhalt (deutscher Ablehnungsgrund).
 */
export async function analyzeUpload(
  file: UploadFileInfo,
  original?: Buffer,
): Promise<{
  bytes: number;
  mime: string;
  sniffed: MagicSniff['format'];
  sha256: string;
  original_format: string;
  extracted: XrechnungBt | null;
  well_formed_xml: boolean | null;
  xml_error: string | null;
  validation: { status: 'not_validated'; validator: null; reason: string };
}> {
  const bytes = original ?? (await readDocumentOriginal(file.path));
  const sniff = assertUploadAllowed(bytes, file.filename);
  let originalFormat = ORIGINAL_FORMAT_BY_SNIFF[sniff.format] ?? sniff.format;
  let extracted: XrechnungBt | null = null;
  let wellFormed: boolean | null = null;
  let xmlError: string | null = null;
  if (sniff.format === 'pdf' && looksLikeZugferdPdf(bytes)) {
    // ZUGFeRD: Erkennung ja, XML-Extraktion FOLGT (dokumentiert).
    originalFormat = 'pdf-xml-candidate';
  } else if (sniff.format === 'xml') {
    const scan = scanXml(bytes.toString('utf8'));
    wellFormed = null; // A regex scanner cannot prove XML well-formedness.
    xmlError = scan.error;
    const bt = extractXrechnungBt(scan);
    if (bt) {
      originalFormat =
        bt.standard === 'ubl' ? 'ubl-xml-candidate' : 'cii-xml-candidate';
      extracted = bt;
    }
  }
  return {
    bytes: bytes.length,
    mime: sniff.mime,
    sniffed: sniff.format,
    sha256: sha256Hex(bytes),
    original_format: originalFormat,
    extracted,
    well_formed_xml: wellFormed,
    xml_error: xmlError,
    validation: {
      status: 'not_validated',
      validator: null,
      reason:
        'Nur Formathinweise und unbestätigte Feldextraktion. Keine XML-/EN16931-/XRechnungsvalidierung; PDF-XML-Extraktion nicht unterstützt.',
    },
  };
}
