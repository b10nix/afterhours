process.env.TZ = 'UTC';
import * as dns from 'dns';
try {
  dns.setDefaultResultOrder('ipv4first');
} catch {}

import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from '@fastify/helmet';
import fastifyCookie from '@fastify/cookie';

import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './common/filters/http-exception.filter';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { StructuredLogger } from './common/logging/logger.service';

async function bootstrap() {
  const logger = new StructuredLogger();

  const fastifyAdapter = new FastifyAdapter({
    logger: false, // Using our own structured logger
    // Trust only loopback/private reverse-proxy hops (e.g. Caddy inside Docker)
    // so client-spoofed leftmost X-Forwarded-For values are never trusted blindly.
    trustProxy: 'loopback, linklocal, uniquelocal',
    bodyLimit: 10 * 1024 * 1024, // 10MB limit
    requestIdHeader: 'x-request-id',
  });

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    fastifyAdapter,
    {
      logger,
      bufferLogs: true,
    },
  );

  const config = app.get(ConfigService);
  const isProduction = config.get<boolean>('isProduction', false);

  // Security Headers via @fastify/helmet
  await app.register(helmet, {
    contentSecurityPolicy: isProduction ? undefined : false,
    crossOriginEmbedderPolicy: false,
  });

  // Fastify Cookie plugin
  await app.register(fastifyCookie);

  // CORS Configuration
  const corsOrigins = config.get<string[]>('server.corsOrigins', ['*']);
  app.enableCors({
    origin: (origin, callback) => {
      // Disallow broad trust of Origin: null
      if (origin === 'null') {
        return callback(new Error('Origin null is rejected for API security'), false);
      }
      if (corsOrigins.includes('*') || !origin || corsOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${origin} not allowed by CORS`), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID', 'X-Admin-CSRF'],
  });

  // Global Prefix
  app.setGlobalPrefix('api');

  // Global Filters & Interceptors
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalInterceptors(new LoggingInterceptor());

  // Global Validation Pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // Enable Graceful Shutdown Hooks
  app.enableShutdownHooks();

  // Swagger Documentation (conditional based on ENABLE_SWAGGER)
  const enableSwagger = config.get<boolean>('server.enableSwagger', !isProduction);
  if (enableSwagger) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Afterhours V2 API')
      .setDescription('Social Music Streaming Platform — Backend Foundation API')
      .setVersion('2.0.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
    logger.log('Swagger API Documentation enabled at /api/docs', 'Bootstrap');
  }

  const port = config.get<number>('server.port', 3000);
  const host = config.get<string>('server.host', '0.0.0.0');

  await app.listen(port, host);
  logger.log(`Afterhours V2 Server listening on http://${host}:${port}`, 'Bootstrap');
}

void bootstrap();
