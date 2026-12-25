import type { FormGroup } from '../annual-accounts/xbrl/report';

/** Legal form in the master data of the E-Bilanz: code below
 * genInfo.company.id.legalStatus.legalStatus and the group whose fields
 * apply. Source: list of legal forms in chapter B.4 of the technical guide to
 * the HGB taxonomy 6.10 (08.06.2026), unchanged since 6.9. A limited
 * partnership whose general partner has no code of its own stays a KG. */
const CODES: Record<FormGroup, Record<string, readonly string[]>> = {
  sole_proprietor: {
    EUN: ['sole_trader'],
    FB: ['freelancer'],
    EU: ['registered_merchant'],
    LFW: ['farmer'],
    'Other.EUN': ['foreign_sole_eu', 'foreign_sole_non_eu'],
  },
  partnership: {
    GBR: ['gbr', 'egbr'],
    OHG: ['ohg', 'kgaa_co_ohg'],
    KG: ['kg', 'se_co_kg', 'kgaa_co_kg', 'eg_co_kg', 'stiftung_co_kg'],
    GKG: ['gmbh_co_kg', 'ug_co_kg'],
    AGKG: ['ag_co_kg'],
    GOHG: ['gmbh_co_ohg', 'ug_co_ohg'],
    AGOHG: ['ag_co_ohg'],
    PG: ['partg', 'partg_mbb'],
    EWI: ['ewiv'],
    soPG: ['other_partnership'],
    'Other.MUN': ['foreign_partnership_eu', 'foreign_partnership_non_eu'],
  },
  corporation: {
    GMBH: ['gmbh'],
    UG: ['ug'],
    AG: ['ag'],
    SE: ['se'],
    KGAA: ['kgaa', 'gmbh_co_kgaa', 'ug_co_kgaa', 'ag_co_kgaa', 'se_co_kgaa'],
    EV: ['ev'],
    NRV: ['unregistered_association', 'trust_foundation'],
    // § 22 BGB: legal person of private law without a code of its own.
    SJPR: ['economic_association'],
    ST: ['foundation'],
    EG: ['eg'],
    SCE: ['sce'],
    KOER: ['bga', 'public_body', 'public_foundation'],
    VVAG: ['vvag'],
    'Other.KOER': ['foreign_corporation_eu', 'foreign_corporation_non_eu'],
  },
};

export interface EBilanzStatus {
  form_group: FormGroup;
  legal_status: string;
}

const STATUS = new Map<string, EBilanzStatus>(
  (Object.keys(CODES) as FormGroup[]).flatMap((form_group) =>
    Object.entries(CODES[form_group]).flatMap(([legal_status, forms]) =>
      forms.map((key): [string, EBilanzStatus] => [
        key,
        { form_group, legal_status },
      ]),
    ),
  ),
);

/** null: this legal form sends no E-Bilanz. */
export const ebilanzStatus = (legalForm: string): EBilanzStatus | null =>
  STATUS.get(legalForm) ?? null;
