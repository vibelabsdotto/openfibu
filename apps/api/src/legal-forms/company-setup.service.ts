import { ConflictException, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { type DbExecutor, writeAudit } from '../common/audit';
import { masterdataWrite } from '../common/masterdata-history';
import { currentTenant, tenantId } from '../common/tenant';
import { ContactsService } from '../contacts/contacts.service';
import { DatabaseService } from '../database/database.service';
import { findLegalForm } from './catalogue';
import type { CompanySetupDto, SetupCompanyDto } from './dto';
import { type CompanyProfile, LegalFormsService } from './legal-forms.service';
import { registerText } from './letterhead';

/**
 * First setup of a company: profile, own company and partners in one
 * transaction. Later changes use the endpoints of the single parts.
 */
@Injectable()
export class CompanySetupService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly legalForms: LegalFormsService,
    private readonly contacts: ContactsService,
  ) {}

  async complete(dto: CompanySetupDto) {
    return masterdataWrite(this.databaseService, async (tx) => {
      if ((await this.legalForms.profiles(tx)).length > 0)
        throw new ConflictException({
          error: 'already_set_up',
          message:
            'Die Unternehmensform ist schon festgelegt. Änderungen gehen unter Einstellungen > Unternehmen.',
        });
      // Only forms with a registered office name one on their invoices.
      const hasOffice = findLegalForm(
        dto.profile.legal_form,
      )?.letterhead.fields.includes('registered_office');
      const saved = await this.legalForms.saveProfile(tx, {
        ...dto.profile,
        registered_office:
          dto.profile.registered_office ||
          (hasOffice && dto.company.city) ||
          '',
      });
      const accounts = [...saved.accounts_created];
      const partners = [];
      for (const partner of dto.partners ?? []) {
        const created = await this.legalForms.insertPartner(tx, partner);
        partners.push(created.partner);
        accounts.push(...created.accounts_created);
      }
      const company = await this.saveCompany(tx, dto.company, saved.profile);
      return {
        profile: saved.profile,
        company,
        partners,
        accounts_created: accounts,
        onboarding_completed_at: await this.markCompleted(tx),
      };
    });
  }

  /** The owner chose to set the company up later: do not ask again. */
  async dismiss() {
    return masterdataWrite(this.databaseService, async (tx) => ({
      onboarding_completed_at: await this.markCompleted(tx),
    }));
  }

  private async markCompleted(tx: DbExecutor): Promise<string> {
    const res = await tx.execute(
      sql`insert into tenant_settings (tenant_id, onboarding_completed_at, updated_at)
        values (${tenantId()}, now(), now())
        on conflict (tenant_id) do update set
          onboarding_completed_at = coalesce(tenant_settings.onboarding_completed_at, excluded.onboarding_completed_at),
          updated_at = now()
        returning onboarding_completed_at`,
    );
    const at = new Date(
      (res.rows as { onboarding_completed_at: string }[])[0]
        .onboarding_completed_at,
    ).toISOString();
    await writeAudit(tx, {
      actor: currentTenant().email,
      action: 'company_setup.complete',
      entity: 'tenant_settings',
      entityId: tenantId(),
      after: { onboarding_completed_at: at },
    });
    return at;
  }

  /** Always a company, also for one person: invoices and VAT returns read the
   * sender and its tax numbers from there. Known details stay. */
  private async saveCompany(
    tx: DbExecutor,
    dto: SetupCompanyDto,
    profile: CompanyProfile,
  ) {
    const current = await this.contacts.ownCompany(tx);
    const stored = current?.company_details ?? {};
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    const register = registerText(
      profile.register_type,
      profile.register_court,
      profile.register_number,
    );
    const values = {
      entity_type: 'company',
      display_name: dto.name,
      email: dto.email ?? current?.email,
      phone: dto.phone ?? current?.phone,
      types: [...new Set([...(current?.types ?? []), 'own'])],
      company_details: {
        // A stored official name would otherwise win over the new name.
        legal_name:
          current?.display_name === dto.name ? text(stored.legal_name) : '',
        tax_id: dto.vat_id ?? text(stored.tax_id),
        tax_number: dto.tax_number ?? text(stored.tax_number),
        commercial_register: register || text(stored.commercial_register),
        managing_director:
          profile.management.map((m) => m.name).join(', ') ||
          text(stored.managing_director),
        registered_office:
          profile.registered_office || text(stored.registered_office),
        iban: text(stored.iban),
        bic: text(stored.bic),
      },
    };
    const addresses = current?.addresses ?? [];
    const before =
      addresses.find((item) => item.kind === 'billing') ?? addresses.at(0);
    const address = {
      kind: 'billing',
      street: dto.street ?? before?.street ?? '',
      zip: dto.zip ?? before?.zip ?? '',
      city: dto.city ?? before?.city ?? '',
      country: dto.country ?? before?.country ?? 'DE',
    };
    const others = addresses.filter((item) => item !== before);
    const input = { ...values, addresses: [address, ...others] };
    return current
      ? this.contacts.updateIn(tx, current.id, input)
      : this.contacts.createIn(tx, input);
  }
}
