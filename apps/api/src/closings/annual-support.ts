import type { CompanyProfile } from '../legal-forms/legal-forms.service';
import {
  explainingProfile,
  sphereScheme,
  taxProperties,
  type FiscalYear,
} from '../legal-forms/profile';
import type { LegalForm } from '../legal-forms/types';

export interface AnnualUnsupported {
  supported: false;
  code: string;
  message: string;
  /** Next step in the web app and in the CLI, where there is one. */
  link?: string;
  command?: string;
}

export const noProfile = (message: string): AnnualUnsupported => ({
  ...unsupported('no_profile', message),
  link: '/settings/company',
  command:
    'openfibu company profile set --valid-from <gründung> --legal-form <form> --dry-run',
});

export const unsupported = (
  code: string,
  message: string,
): AnnualUnsupported => ({ supported: false, code, message });

/** Companies without a balance sheet the guided closing covers. */
export function cashSupport(
  profile: CompanyProfile,
  form: LegalForm,
  /** Fiscal year and history, where the year itself can rule a closing out. */
  profiles: CompanyProfile[],
  range: FiscalYear,
): AnnualUnsupported | null {
  const tax = taxProperties(profile)!;
  const taxed = tax.income_tax !== 'none';
  if (profile.corporate_tax_option)
    return unsupported(
      'corporate_tax_option_unsupported',
      'Wer wie eine GmbH besteuert wird, braucht eine Bilanz (§ 1a Abs. 3 Satz 6 KStG). Wähle sie in den Einstellungen.',
    );
  if (form.foreign)
    return unsupported(
      'legal_form_unsupported',
      `Der geführte Abschluss ist für ${form.label} noch nicht da.`,
    );
  const separate = sphereScheme(profile) === 'separate_income';
  if (profile.activity === 'asset_management' && !separate)
    return unsupported(
      'asset_management_unsupported',
      'Für vermietete Häuser und Kapitalanlagen gibt es andere Formulare (Anlage V, Anlage KAP). Der geführte Abschluss kann sie noch nicht.',
    );
  if (tax.trade_tax === 'economic_only' && !profile.charitable && !separate)
    return unsupported(
      'partial_taxation_unsupported',
      `Nur ein Teil von ${form.label} ist steuerpflichtig. Der geführte Abschluss kann das hier noch nicht trennen. Wende dich an eine Steuerberatung.`,
    );
  if (separate) {
    const reason = separateSupport(profile, form, profiles, range);
    if (reason) return reason;
  }
  if (
    taxed &&
    !separate &&
    !profile.charitable &&
    profile.profit_method === 'records'
  )
    return unsupported(
      'profit_method_unsupported',
      'Für die Steuer braucht dieses Unternehmen eine EÜR. Wähle sie in den Einstellungen.',
    );
  if (profile.in_liquidation)
    return unsupported(
      'liquidation_unsupported',
      'Der geführte Abschluss ist für Unternehmen in Liquidation noch nicht da.',
    );
  if (profile.fiscal_year_start_month !== 1)
    return unsupported(
      'fiscal_year_unsupported',
      'Der geführte Abschluss geht bisher nur, wenn das Geschäftsjahr im Januar beginnt.',
    );
  return null;
}

/** An association or foundation that is not charitable, taxed by kind of
 * income. */
function separateSupport(
  profile: CompanyProfile,
  form: LegalForm,
  profiles: CompanyProfile[],
  range: FiscalYear,
): AnnualUnsupported | null {
  // BFH 23.09.2026, I R 27/23
  if (
    !form.separate_income!.economic_purpose &&
    profile.activity === 'commercial'
  )
    return unsupported(
      'economic_purpose_unsupported',
      'Ohne Eintrag im Vereinsregister gilt ein Verein mit wirtschaftlichem Hauptzweck als Personengesellschaft (BFH I R 27/23). Ändere die Unternehmensform. Ist der Betrieb nur Nebensache, ändere die Tätigkeit.',
    );
  if (profile.founded_on && profile.founded_on >= range.from)
    return unsupported(
      'founding_year_unsupported',
      'Das Gründungsjahr kann der geführte Abschluss hier noch nicht. Mach es mit einer Steuerberatung, ab dem nächsten Jahr geht es hier.',
    );
  if (explainingProfile(profiles, range.from)?.charitable)
    return unsupported(
      'exemption_change_unsupported',
      'Die Gemeinnützigkeit ist im Jahr weggefallen. Dafür ist eine eigene Rechnung nötig (§ 13 KStG). Wende dich an eine Steuerberatung.',
    );
  return null;
}
