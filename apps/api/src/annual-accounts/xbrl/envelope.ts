import type { EBilanzReport, ReportSender } from './report';
import { cleanText, escapeXml } from './xml';

/** Frame around the XBRL instance as ERiC expects it: procedure ElsterBilanz,
 * kind of data Bilanz. Encryption, compression and signature are added by
 * ERiC. Ported from nullkommanix (MIT, see LICENSE.nullkommanix). */

const ELSTER = 'http://www.elster.de/elsterxml/schema/v11';
const EBILANZ = 'http://rzf.fin-nrw.de/RMS/EBilanz/2016/XMLSchema';
/** Marks a transmission the servers check and then drop. */
export const TEST_MARK = '700000004';
export const PRODUCT = { name: 'OpenFibu', version: '1' };

/** Sender: ten parts separated by semicolons, 256 characters at most. */
export function senderLine(s: ReportSender): string {
  const parts = [
    s.name,
    s.street,
    s.house_no,
    '',
    '',
    s.zip_code,
    s.city,
    s.country,
    s.phone,
    s.email,
  ].map((part) =>
    cleanText(part)
      .replace(/;/g, ',')
      .replace(/[–—·]/g, '-')
      .replace(/[„“”]/g, '"')
      .replace(/’/g, "'"),
  );
  const over = parts.join('; ').length - 256;
  if (over > 0)
    parts[0] = parts[0].slice(0, Math.max(1, parts[0].length - over));
  return parts.join('; ').slice(0, 256);
}

export function wrapForElster(input: {
  report: EBilanzReport;
  instance: string;
  sender: ReportSender;
  /** Five digits, given to the manufacturer of the software. */
  manufacturer_id: string;
  test: boolean;
}): string {
  const { report, instance, sender, manufacturer_id: id, test } = input;
  if (!/^\d{5}$/.test(id)) throw new Error('manufacturer_id_invalid');
  const office = report.company.tax_office_number;
  if (!/^\d{4}$/.test(office)) throw new Error('tax_office_number_invalid');
  const day = report.period.to.replace(/-/g, '');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<Elster xmlns="${ELSTER}"><TransferHeader version="11"><Verfahren>ElsterBilanz</Verfahren><DatenArt>Bilanz</DatenArt><Vorgang>send-Auth</Vorgang>${test ? `<Testmerker>${TEST_MARK}</Testmerker>` : ''}<HerstellerID>${id}</HerstellerID><DatenLieferant>${escapeXml(senderLine(sender))}</DatenLieferant><Datei><Verschluesselung>CMSEncryptedData</Verschluesselung><Kompression>GZIP</Kompression><TransportSchluessel></TransportSchluessel></Datei></TransferHeader>`,
    `<DatenTeil><Nutzdatenblock><NutzdatenHeader version="11"><NutzdatenTicket>1</NutzdatenTicket><Empfaenger id="F">${office}</Empfaenger><Hersteller><ProduktName>${PRODUCT.name}</ProduktName><ProduktVersion>${PRODUCT.version}</ProduktVersion></Hersteller></NutzdatenHeader><Nutzdaten><ebilanz:EBilanz version="000002" xmlns:ebilanz="${EBILANZ}"><ebilanz:stichtag>${day}</ebilanz:stichtag>`,
    instance,
    '</ebilanz:EBilanz></Nutzdaten></Nutzdatenblock></DatenTeil></Elster>',
  ].join('\n');
}
