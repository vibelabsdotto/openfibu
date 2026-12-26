import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { toNodeHandler } from 'better-auth/node';
import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { AppModule } from '../app.module';
import type { Auth } from '../auth/auth';
import { AuthProviderToken } from '../auth/auth.constants';
import { AuthService } from '../auth/auth.service';
import type { AuthContext, TokenScope } from '../auth/auth.types';
import { provisionFirstOwner } from '../auth/provision-owner';
import { FlatErrorFilter } from '../common/flat-error.filter';
import { AuthRateLimiter } from '../common/security/auth-rate-limit';
import { configureHttpSecurity } from '../common/security/http-security';
import { runWithTenant } from '../common/tenant';
import { validationException } from '../common/validation-errors';
import { DatabaseService } from '../database/database.service';
import { openTestSchema } from '../database/pg-schema.testing';

export const PASSWORD = 'synthetic-password-2026';

/** The whole API as main.ts starts it, on loopback and in its own schema. */
export async function startApi(
  options: { port?: number; baseURL?: string } = {},
) {
  const before = { ...process.env };
  const test = await openTestSchema('mcp');
  Object.assign(process.env, {
    DATABASE_URL: test.db.databaseUrl,
    BETTER_AUTH_SECRET: 'synthetic-mcp-test-secret-with-32-bytes-or-more',
    SES_ACCESS_KEY_ID: '',
  });
  // The schema is migrated already; the service would look at `public`.
  Object.assign(test.db, {
    isReady: true,
    onModuleInit: () => Promise.resolve(),
  });
  const probe = options.port ?? (await freePort());
  const baseURL = options.baseURL ?? `http://localhost:${probe}`;
  process.env.BETTER_AUTH_URL = baseURL;
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(DatabaseService)
    .useValue(test.db)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>({
    bodyParser: false,
    logger: ['error', 'warn'],
  });
  configureHttpSecurity(
    app.getHttpAdapter().getInstance(),
    { allowedOrigins: [baseURL] },
    toNodeHandler(app.get<Auth>(AuthProviderToken)),
    app.get(AuthRateLimiter),
  );
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      exceptionFactory: validationException,
    }),
  );
  app.useGlobalFilters(new FlatErrorFilter());
  await app.listen(probe, 'localhost');

  const users = app.get(AuthService);
  /** A company of its own with an owner who can sign in. */
  const company = async () => {
    const tenantId = randomUUID();
    const email = `${tenantId}@synthetic.invalid`;
    await test.db.pool.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [
      tenantId,
      'Synthetic company',
    ]);
    await runWithTenant({ tenantId, email, role: 'owner' }, () =>
      test.db.transaction((tx) => test.db.seedTenant(tx, tenantId)),
    );
    const { id } = await provisionFirstOwner(test.db, app.get(ConfigService), {
      tenantId,
      email,
      name: 'Synthetic owner',
      password: PASSWORD,
      reason: 'test',
    });
    const owner: AuthContext = {
      tenantId,
      email,
      userId: id,
      role: 'owner',
      via: 'session',
    };
    const token = async (...scopes: TokenScope[]) =>
      (await users.createToken(owner, 'Agent', scopes)).token;
    return { ...owner, token };
  };
  const close = async () => {
    await app.close();
    await test.close();
    process.env = before;
  };
  return { app, db: test.db, baseURL, company, close };
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, 'localhost');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
