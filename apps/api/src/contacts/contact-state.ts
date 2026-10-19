import type { ContactShape } from './contacts.service';
import type { CreateContactDto, UpdateContactDto } from './dto';

/** Comparable contact state for retry checks. A repeated create with the same
 * idempotency_key, or a repeated update after its own write already landed,
 * must describe exactly the stored state; anything else is a conflict. */
type State = Record<string, unknown>;

const text = (value: unknown, fallback = ''): string => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean')
    return `${value}`;
  return JSON.stringify(value);
};
const date = (value: unknown) => {
  if (value instanceof Date) {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return text(value).slice(0, 10);
};
const set = (values: string[]) => [...new Set(values)].sort();
const companyFields = [
  'legal_name',
  'tax_id',
  'tax_number',
  'commercial_register',
  'managing_director',
  'registered_office',
  'logo_path',
  'iban',
  'bic',
] as const;

type Address = NonNullable<CreateContactDto['addresses']>[number];
function addresses(list: Address[], withIds: boolean) {
  return list
    .map((a) =>
      [
        withIds ? text(a.id) : '',
        text(a.kind, 'other'),
        text(a.street),
        text(a.zip),
        text(a.city),
        text(a.country, 'DE'),
      ].join('\u0000'),
    )
    .sort();
}
function company(details: Record<string, unknown> | null | undefined) {
  if (!details) return null;
  return Object.fromEntries(companyFields.map((f) => [f, text(details[f])]));
}
function person(details: Record<string, unknown> | null | undefined) {
  if (!details) return null;
  return {
    first_name: text(details['first_name']),
    last_name: text(details['last_name']),
    birth_date: date(details['birth_date']),
    position: text(details['position']),
  };
}

function stored(contact: ContactShape, withIds: boolean): State {
  return {
    entity_type: contact.entity_type,
    display_name: contact.display_name,
    abbreviation: contact.abbreviation,
    email: contact.email,
    phone: contact.phone,
    website: contact.website,
    notes: contact.notes,
    addresses: addresses(contact.addresses, withIds),
    company: company(contact.company_details),
    person: person(contact.person_details),
    types: set(contact.types),
    roles: set(contact.roles),
  };
}

/** The state the write would produce, following create/update in
 * contacts.service.ts: omitted fields keep the current (or default) value. */
function target(
  dto: CreateContactDto | UpdateContactDto,
  current: ContactShape | undefined,
  withIds: boolean,
): State {
  const entityType = dto.entity_type ?? current?.entity_type ?? 'company';
  const detailsGiven =
    dto.company_details !== undefined || dto.person_details !== undefined;
  const currentLogo = text(current?.company_details?.['logo_path']);
  return {
    entity_type: entityType,
    display_name: dto.display_name ?? current?.display_name ?? '',
    abbreviation: dto.abbreviation ?? current?.abbreviation ?? '',
    email: dto.email ?? current?.email ?? '',
    phone: dto.phone ?? current?.phone ?? '',
    website: dto.website ?? current?.website ?? '',
    notes: dto.notes ?? current?.notes ?? '',
    addresses:
      dto.addresses !== undefined
        ? addresses(dto.addresses, withIds)
        : addresses(current?.addresses ?? [], withIds),
    company: detailsGiven
      ? entityType === 'company' && dto.company_details
        ? company({
            ...dto.company_details,
            logo_path: dto.company_details.logo_path ?? currentLogo,
          })
        : null
      : company(current?.company_details),
    person: detailsGiven
      ? entityType === 'person' && dto.person_details
        ? person({ ...dto.person_details })
        : null
      : person(current?.person_details),
    types: set(dto.types ?? current?.types ?? []),
    roles: set(dto.roles ?? current?.roles ?? []),
  };
}

export function contactMatches(
  dto: CreateContactDto | UpdateContactDto,
  saved: ContactShape,
  current?: ContactShape,
): boolean {
  // Address IDs are compared only when the request sets all of them.
  const withIds =
    dto.addresses === undefined || dto.addresses.every((a) => !!a.id);
  return (
    JSON.stringify(target(dto, current, withIds)) ===
    JSON.stringify(stored(saved, withIds))
  );
}
