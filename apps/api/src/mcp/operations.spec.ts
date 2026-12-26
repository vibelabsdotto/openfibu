import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import type { ModulesContainer } from '@nestjs/core';
import { AppModule } from '../app.module';
import {
  argumentProblems,
  buildCatalogue,
  httpCall,
  searchFunctions,
} from './catalogue';
import { applicationRoutes } from './routes';

/** Every controller of the application, without starting it. */
function moduleControllers(root: unknown): ModulesContainer {
  const controllers = new Map<unknown, { metatype: unknown }>();
  const seen = new Set<unknown>();
  const visit = (entry: unknown) => {
    const module =
      typeof entry === 'object' && entry !== null && 'module' in entry
        ? entry.module
        : entry;
    if (typeof module !== 'function' || seen.has(module)) return;
    seen.add(module);
    const of = (key: string) =>
      (Reflect.getMetadata(key, module) ?? []) as unknown[];
    of(MODULE_METADATA.CONTROLLERS).forEach((controller) =>
      controllers.set(controller, { metatype: controller }),
    );
    of(MODULE_METADATA.IMPORTS).forEach(visit);
  };
  visit(root);
  return new Map([['app', { controllers }]]) as unknown as ModulesContainer;
}

describe('functions of /mcp', () => {
  const routes = applicationRoutes(moduleControllers(AppModule));
  const catalogue = buildCatalogue(routes);
  const fn = (name: string) => {
    const found = catalogue.functions.get(name);
    if (!found) throw new Error(name);
    return found;
  };

  it('classifies every route of the API', () => {
    expect(routes.size).toBeGreaterThan(300);
    expect(() =>
      buildCatalogue(
        new Map(routes).set('POST /v1/new', {
          ...routes.get('POST /v1/skr')!,
          id: 'POST /v1/new',
        }),
      ),
    ).toThrow('mcp_unclassified_routes: POST /v1/new');
  });

  it('never offers access, credentials or sending to an authority', () => {
    const offered = [...catalogue.functions.values()].map((f) => f.route);
    for (const route of offered) {
      expect(route).not.toMatch(/\/v1\/(users|tokens)/);
      expect(route).not.toMatch(/credentials|ebilanz\/:report\/send/);
    }
  });

  it('reads with GET, or with a POST that is a check', () => {
    for (const f of catalogue.functions.values()) {
      if (f.method === 'GET') expect(f.effect).toBe('read');
      else if (f.effect === 'read') expect(f.path).toMatch(/preview|\/check$/);
      if (f.method === 'DELETE') expect(f.effect).toBe('commit');
    }
  });

  it('describes every argument', () => {
    const open = [...catalogue.functions.values()].flatMap((f) =>
      Object.entries(f.schema.properties)
        .filter(([, schema]) => !Object.keys(schema).length)
        .map(([name]) => `${f.name}.${name}`),
    );
    expect(open).toEqual([]);
  });

  it('keeps a cancellation out of the function that edits drafts', () => {
    expect(fn('invoices.update').effect).toBe('write');
    expect(
      argumentProblems(fn('invoices.update'), {
        id: 'x',
        expected_version: 1,
        status: 'cancelled',
      }),
    ).toMatchObject({ unknown: ['status'] });
    expect(fn('invoices.cancel').effect).toBe('commit');
    // Issues a draft quote, books payments, or stays for good.
    for (const name of [
      'quotes.convert',
      'invoices.convert_quote',
      'banking.sync',
      'banking.continue',
      'bookings.add_evidence',
    ])
      expect(fn(name).effect).toBe('commit');
  });

  it('sorts flat arguments into path, query and body', () => {
    expect(
      httpCall(fn('closings.save_input'), {
        year: '2025',
        ends_on: '2025-06-30',
        kind: 'answers',
        data: { a: 1 },
      }),
    ).toEqual({
      method: 'PUT',
      url: '/v1/closings/years/2025/inputs?ends_on=2025-06-30',
      body: { kind: 'answers', data: { a: 1 } },
    });
    expect(
      httpCall(fn('reports.trial_balance'), {
        as_of: '2026-01-31',
        include_drafts: true,
      }).url,
    ).toBe('/v1/reports/trial-balance?as-of=2026-01-31&include_drafts=true');
  });

  it('names missing, unknown and path-breaking arguments', () => {
    expect(argumentProblems(fn('bookings.get'), {})).toMatchObject({
      missing: ['id'],
    });
    expect(
      argumentProblems(fn('bookings.get'), { id: '../users' }),
    ).toMatchObject({ invalid: ['id'] });
    expect(argumentProblems(fn('bookings.list'), { form: 'x' })).toMatchObject({
      unknown: ['form'],
    });
  });

  it('finds functions by everyday words', () => {
    const first = (query: string, n = 4) =>
      searchFunctions(catalogue, query, n).map((f) => f.name);
    expect(first('Rechnung anlegen')).toContain('invoices.create');
    expect(first('Beleg hochladen')).toContain('documents.create');
    expect(first('Monat festschreiben')).toContain('periods.lock');
    expect(first('Bankumsatz kontieren')).toContain('bookings.kontieren');
    expect(first('Umsatzsteuervoranmeldung')).toContain('vat.preview');
    expect(first('wer muss gemahnt werden, Mahnung')).toContain(
      'reminders.list',
    );
    expect(first('offene Posten')).toContain('open_items.list');
  });
});
