import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';

export class AddressDto {
  @IsOptional()
  @IsString()
  id?: string;

  @IsOptional()
  @IsIn(['billing', 'shipping', 'other'])
  kind?: string;

  @IsOptional()
  @IsString()
  street?: string;

  @IsOptional()
  @IsString()
  zip?: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsString()
  country?: string;
}

export class CompanyDetailsDto {
  @IsOptional()
  @IsString()
  legal_name?: string;

  @IsOptional()
  @IsString()
  tax_id?: string;

  @IsOptional()
  @IsString()
  tax_number?: string;

  @IsOptional()
  @IsString()
  commercial_register?: string;

  @IsOptional()
  @IsString()
  managing_director?: string;

  @IsOptional()
  @IsString()
  registered_office?: string;

  @IsOptional()
  @IsString()
  logo_path?: string;

  @IsOptional()
  @IsString()
  iban?: string;

  @IsOptional()
  @IsString()
  bic?: string;
}

export class PersonDetailsDto {
  @IsOptional()
  @IsString()
  first_name?: string;

  @IsOptional()
  @IsString()
  last_name?: string;

  @IsOptional()
  @IsString()
  birth_date?: string;

  @IsOptional()
  @IsString()
  position?: string;
}

export class CreateContactDto {
  @IsOptional()
  @IsIn(['company', 'person'])
  entity_type?: string;

  @IsString()
  @IsNotEmpty()
  display_name!: string;

  @IsOptional()
  @IsString()
  abbreviation?: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  website?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AddressDto)
  addresses?: AddressDto[];

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => CompanyDetailsDto)
  company_details?: CompanyDetailsDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PersonDetailsDto)
  person_details?: PersonDetailsDto;

  /** CONTRACT §2 contact_type_links.type (customer|supplier|own|insurance|other). */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  types?: string[];

  /** Freie Rollen (person_roles). */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  roles?: string[];

  /** Optional retry key (UUID). The same key with the same content returns the
   * contact created first (200, replayed); different content → 409
   * idempotency_conflict. Ignored on PUT. */
  @IsOptional()
  @IsUUID()
  idempotency_key?: string;
}

export class UpdateContactDto extends CreateContactDto {
  @IsOptional()
  @IsString()
  declare display_name: string;

  /** Optional version check: the updated_at the client last read. A different
   * stored value → 409 stale_record, unless the stored state already equals
   * the requested one (a retry of this same write; 200, replayed). */
  @IsOptional()
  @IsISO8601({ strict: true })
  expected_updated_at?: string;
}
