import type { CompanyProfile } from '../legal-forms/legal-forms.service';
import { taxProperties } from '../legal-forms/profile';
import type { LegalForm } from '../legal-forms/types';

export interface AnnualUnsupported {
  supported: false;
  code: string;
  message: string;
}

export const unsupported = (
  code: string,
  message: string,
): AnnualUnsupported => ({ supported: false, code, message });

/** Companies without a balance sheet the guided closing covers. */
export function cashSupport(
  profile: CompanyProfile,
  form: LegalForm,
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
  if (profile.activity === 'asset_management')
    return unsupported(
      'asset_management_unsupported',
      'Für vermietete Häuser und Kapitalanlagen gibt es andere Formulare (Anlage V, Anlage KAP). Der geführte Abschluss kann sie noch nicht.',
    );
  if (tax.trade_tax === 'economic_only' && !profile.charitable)
    return unsupported(
      'partial_taxation_unsupported',
      `Nur ein Teil von ${form.label} ist steuerpflichtig. Ohne Gemeinnützigkeit kann der geführte Abschluss das noch nicht trennen.`,
    );
  if (taxed && !profile.charitable && profile.profit_method === 'records')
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
