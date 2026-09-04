import { ConsoleLogger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { toNodeHandler } from 'better-auth/node';
import { json } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { AuthProviderToken } from './auth/auth.constants';
import type { Auth } from './auth/auth';
import { FlatErrorFilter } from './common/flat-error.filter';
import { OriginGuardMiddleware } from './common/security/origin-guard';

async function bootstrap(): Promise<void> {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.startsWith('replace-me')) {
    throw new Error(
      'BETTER_AUTH_SECRET must be set to a real secret (32+ bytes) — see apps/api/.env.example',
    );
  }

  // bodyParser:false — Better Auth under /api/auth/* is mounted BEFORE any
  // JSON parsing so it sees the raw request stream; all other routes get
  // an explicit JSON parser below (P2-05: 1 MB; vorher 3 MB pro CONTRACT
  // §4 — Anpassung des Contracts ist im Audit-Report dokumentiert).
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: new ConsoleLogger({ json: true }),
    bodyParser: false,
  });

  const config = app.get(ConfigService);
  const corsOrigin = config.get<string>('CORS_ORIGIN');
  const allowedOrigins = (corsOrigin ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (allowedOrigins.length > 0) {
    app.enableCors({
      origin: allowedOrigins,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type'],
      credentials: true,
    });
  }

  // Better Auth handler — BEFORE the Nest router + body parser, so the API
  // guard never applies here (CONTRACT §3).
  const auth = app.get<Auth>(AuthProviderToken);
  app.use('/api/auth', toNodeHandler(auth));

  // P2-03: CSRF/Origin-Guard für session-authentifizierte Schreibzugriffe —
  // NACH Better-Auth-Middleware (eigene CSRF-Verteidigung), VOR dem
  // Nest-Router. Bearer-Requests sind ausgenommen.
  app.use(new OriginGuardMiddleware(allowedOrigins));

  // Manual JSON parser for everything else. P2-05: 1 MB Limit nur für
  // json/urlencoded — Dokument-Uploads sind multipart (multer) und
  // laufen nicht durch diesen Parser.
  app.use(json({ limit: '1mb' }));

  // Ops hardening: no framework fingerprint, security headers.
  app.set('x-powered-by', false);
  app.use(helmet({ contentSecurityPolicy: false }));

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new FlatErrorFilter());

  app.enableShutdownHooks();
  await app.listen(config.get<number>('PORT') ?? 3120, '0.0.0.0');
}

void bootstrap();
