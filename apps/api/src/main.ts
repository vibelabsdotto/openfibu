import { ConsoleLogger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { toNodeHandler } from 'better-auth/node';
import { AppModule } from './app.module';
import { validateDocumentStorageConfig } from './documents/document-storage';
import { AuthProviderToken } from './auth/auth.constants';
import type { Auth } from './auth/auth';
import { FlatErrorFilter } from './common/flat-error.filter';
import { validationException } from './common/validation-errors';
import { configureHttpSecurity } from './common/security/http-security';
import { AuthRateLimiter } from './common/security/auth-rate-limit';

async function bootstrap(): Promise<void> {
  // AuthService and createAuth validate the ConfigService-resolved secret.

  // bodyParser:false — Better Auth under /api/auth/* is mounted BEFORE any
  // JSON parsing so it sees the raw request stream; all other routes get
  // an explicit JSON parser below (P2-05: 1 MB; vorher 3 MB pro CONTRACT
  // §4 — Anpassung des Contracts ist im Audit-Report dokumentiert).
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: new ConsoleLogger({ json: true }),
    bodyParser: false,
  });

  validateDocumentStorageConfig();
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

  const auth = app.get<Auth>(AuthProviderToken);
  configureHttpSecurity(
    app.getHttpAdapter().getInstance(),
    {
      allowedOrigins,
      trustedProxyCidrs: (config.get<string>('TRUSTED_PROXY_CIDRS') ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    },
    toNodeHandler(auth),
    app.get(AuthRateLimiter),
  );

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      // Every wrong field is named, never its value.
      exceptionFactory: validationException,
    }),
  );
  app.useGlobalFilters(new FlatErrorFilter());

  // As the first process of a container a signal to itself would do nothing.
  app.enableShutdownHooks([], { useProcessExit: true });
  await app.listen(
    config.get<number>('PORT') ?? 3120,
    config.get<string>('HOST') ?? '0.0.0.0',
  );
}

void bootstrap();
