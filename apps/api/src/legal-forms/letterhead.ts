import type { LegalForm, RegisterType } from './types';

/** Details a business letter must carry, from the letterhead rule of the
 * catalogue. Pure: reads the profile, the partners and the own company. */

export interface LetterheadCompany {
  name: string;
  registered_office: string;
  /** Free text of the company data, used while the profile names no register. */
  commercial_register: string;
  managing_director: string;
}

export interface LetterheadPartner extends LetterheadCompany {
  role: string;
  natural_person: boolean;
}

export interface LetterheadProfile {
  in_formation: boolean;
  in_liquidation: boolean;
  register_type: RegisterType | null;
  register_court: string;
  register_number: string;
  registered_office: string;
  management: { name: string; role: string; chair: boolean }[];
  supervisory_board_chair: string;
  extras: Record<string, unknown>;
}

export interface Letterhead {
  /** Ready to print, one detail each. */
  lines: string[];
  missing: { field: string; message: string }[];
  basis: string;
}

const REGISTERS: Record<RegisterType, string> = {
  HRA: 'Handelsregister',
  HRB: 'Handelsregister',
  GnR: 'Genossenschaftsregister',
  PR: 'Partnerschaftsregister',
  GsR: 'Gesellschaftsregister',
  VR: 'Vereinsregister',
  StiftR: 'Stiftungsregister',
};

const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Does the company name show the legal form, abbreviated or written out? */
function namesForm(name: string, form: LegalForm): boolean {
  if (!form.suffix) return true;
  const text = bare(name);
  const limited = 'haftungsbeschränkt';
  if (bare(form.suffix).includes(limited) && !text.includes(limited))
    return false;
  return [form.suffix, form.label, ...form.search].some((s) =>
    text.includes(bare(s)),
  );
}

export function registerText(
  type: RegisterType | null,
  court: string,
  number: string,
): string {
  if (!court.trim() || !number.trim()) return '';
  const place = /gericht/i.test(court) ? court.trim() : `Amtsgericht ${court}`;
  const entry = /^\d/.test(number.trim())
    ? `${type ? `${type} ` : ''}${number.trim()}`
    : number.trim();
  return `${place}, ${entry}`;
}

export function letterhead(
  form: LegalForm,
  profile: LetterheadProfile,
  company: LetterheadCompany,
  partners: readonly LetterheadPartner[],
): Letterhead {
  const lines: string[] = [];
  const missing: Letterhead['missing'] = [];
  const miss = (field: string, message: string) =>
    missing.push({ field, message });
  const line = (label: string, text: string) => lines.push(`${label}: ${text}`);
  const needs = new Set(form.letterhead.fields);

  if (profile.in_formation) lines.push('in Gründung');
  if (profile.in_liquidation && form.liquidation)
    lines.push(form.liquidation.addition);

  if (needs.has('owner_name')) {
    // Without an entry the owner's name is part of the company name, as the
    // setup asks for it.
    const owner = partners.find((p) => p.role === 'owner')?.name.trim();
    if (owner && !bare(company.name).includes(bare(owner)))
      line('Inhaber', owner);
  }
  if (needs.has('legal_form') && !namesForm(company.name, form))
    miss('legal_form', `Im Firmennamen fehlt „${form.suffix}“.`);
  if (needs.has('registered_office')) {
    const office = profile.registered_office || company.registered_office;
    if (office.trim()) line('Sitz', office.trim());
    else miss('registered_office', 'Der Sitz fehlt.');
  }
  if (needs.has('register')) {
    const label = form.register ? REGISTERS[form.register] : 'Register';
    const entry =
      registerText(
        profile.register_type ?? form.register,
        profile.register_court,
        profile.register_number,
      ) || company.commercial_register.trim();
    if (entry) line(label, entry);
    // Before the entry there is no number to name.
    else if (!profile.in_formation)
      miss('register', `Gericht und Nummer im ${label} fehlen.`);
  }
  if (needs.has('foreign_register')) {
    const entry = profile.extras.foreign_register;
    if (typeof entry === 'string' && entry.trim())
      line('Register der Hauptniederlassung', entry.trim());
    else miss('foreign_register', 'Das Register der Hauptniederlassung fehlt.');
  }
  if (needs.has('management')) {
    const people = profile.management.filter((m) => m.name.trim());
    const names = people.map((m) =>
      needs.has('management_chair') && m.chair && people.length > 1
        ? `${m.name.trim()} (Vorsitz)`
        : m.name.trim(),
    );
    const text = names.join(', ') || company.managing_director.trim();
    const liquidators = profile.in_liquidation ? form.liquidation : null;
    const singular =
      liquidators?.organ ?? form.organs.management ?? 'Vertretung';
    const plural =
      liquidators?.organ_plural ?? form.organs.management_plural ?? singular;
    if (text) line(names.length > 1 ? plural : singular, text);
    else miss('management', `${plural}: Es ist niemand eingetragen.`);
    if (
      needs.has('management_chair') &&
      people.length > 1 &&
      !people.some((m) => m.chair)
    )
      miss('management_chair', `Der Vorsitz im ${singular} fehlt.`);
  }
  if (needs.has('supervisory_board_chair')) {
    if (profile.supervisory_board_chair.trim())
      line('Vorsitz im Aufsichtsrat', profile.supervisory_board_chair.trim());
    else if (form.organs.supervisory_board === 'required')
      miss('supervisory_board_chair', 'Der Vorsitz im Aufsichtsrat fehlt.');
  }
  if (needs.has('full_partner_details')) {
    const full = partners.filter(
      (p) => p.role === 'general_partner' && !p.natural_person,
    );
    if (!full.length)
      miss(
        'full_partner_details',
        'Die persönlich haftende Gesellschaft fehlt bei den Beteiligten.',
      );
    for (const p of full) {
      line(
        'Persönlich haftende Gesellschafterin',
        [
          p.name.trim(),
          p.registered_office.trim() && `Sitz ${p.registered_office.trim()}`,
          p.commercial_register.trim(),
          p.managing_director.trim() &&
            `vertreten durch ${p.managing_director.trim()}`,
        ]
          .filter(Boolean)
          .join(', '),
      );
      const absent = [
        !p.registered_office.trim() && 'Sitz',
        !p.commercial_register.trim() && 'Register',
        !p.managing_director.trim() && 'Geschäftsführung',
      ].filter(Boolean);
      if (absent.length)
        miss(
          'full_partner_details',
          `Zu ${p.name.trim()} fehlt: ${absent.join(', ')}. Ergänze es im verknüpften Kontakt.`,
        );
    }
  }
  return { lines, missing, basis: form.letterhead.basis };
}
