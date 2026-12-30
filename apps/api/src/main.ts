import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import * as cookieParser from 'cookie-parser';
import { isAllowedCorsOrigin, resolveCorsPolicy } from './shared/config/cors-origins';

async function bootstrap() {
  // R2.8 — rawBody: true hace que Express entregue los bytes EXACTOS del
  // webhook en req.rawBody; sin esto la firma HMAC se verifica sobre una
  // re-serialización de req.body y cualquier diferencia de bytes rechaza
  // en silencio un pedido YA PAGADO (webhooks.controller.ts).
  const app = await NestFactory.create(AppModule, { rawBody: true });

  const expressApp = app.getHttpAdapter().getInstance();
  expressApp.set('trust proxy', 1);

  app.setGlobalPrefix('api');

  app.use(cookieParser());

  // El panel y las extensiones de navegador (FUSE × Shalom) hablan con el
  // API; ambos necesitan permiso CORS explícito.
  const corsPolicy = resolveCorsPolicy(
    process.env.FRONTEND_URL,
    process.env.FUSE_EXTENSION_ORIGINS,
  );

  app.enableCors({
    origin: (origin, callback) => callback(null, isAllowedCorsOrigin(origin, corsPolicy)),
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  const port = process.env.PORT || 3010;
  await app.listen(port);
  console.log(`[FUSE Control API] Corriendo en http://localhost:${port}/api`);
}

bootstrap();
