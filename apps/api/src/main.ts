import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import {
  ExecutionContext,
  HttpException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import type { CanActivate } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import * as cookieParser from 'cookie-parser';
import { isAllowedCorsOrigin, resolveCorsPolicy } from './shared/config/cors-origins';

/**
 * R2.1 — Configuración ÚNICA del ValidationPipe global, exportada para que la
 * suite ejercite el MISMO pipe que usa el proceso (validation-pipe.spec.ts).
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });
}

/** Rutas de auth cubiertas por el throttle (path termina en uno de estos). */
export const AUTH_THROTTLE_ROUTES = ['/auth/login', '/auth/verify-step-up'];
/** Intentos permitidos por IP dentro de la ventana. */
export const AUTH_THROTTLE_LIMIT = 10;
/** Ventana fija en memoria (1 minuto). */
export const AUTH_THROTTLE_WINDOW_MS = 60_000;
/** Tope de IPs rastreadas: al superarse se depuran las ventanas vencidas. */
const AUTH_THROTTLE_MAX_TRACKED_IPS = 10_000;

/**
 * R2.9 — NO THROTTLER: `@nestjs/throttler` no está en el lockfile ni en el
 * store local (instalación offline imposible), así que este guard implementa
 * un limite fijo por IP en memoria para las 2 rutas de intento de auth
 * (login + step-up): 10 intentos/min por IP → 429, sin tocar el lockout POR
 * CUENTA de `login.use-case.ts` (5 fallos → 15 min), que sigue intacto.
 *
 * Solo matchea POST a `/auth/login` y `/auth/verify-step-up` (con o sin el
 * prefijo global `api`); el resto de rutas pasa sin contar.
 */
export class AuthThrottleGuard implements CanActivate {
  private readonly hits = new Map<string, { count: number; windowStart: number }>();

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const path = String(request.path ?? request.url ?? '').split('?')[0];

    if (request.method !== 'POST' || !AUTH_THROTTLE_ROUTES.some((route) => path.endsWith(route))) {
      return true;
    }

    const now = Date.now();
    if (this.hits.size > AUTH_THROTTLE_MAX_TRACKED_IPS) {
      for (const [ip, entry] of this.hits) {
        if (now - entry.windowStart >= AUTH_THROTTLE_WINDOW_MS) {
          this.hits.delete(ip);
        }
      }
    }

    const ip = request.ip || request.socket?.remoteAddress || 'unknown';
    let entry = this.hits.get(ip);
    if (!entry || now - entry.windowStart >= AUTH_THROTTLE_WINDOW_MS) {
      entry = { count: 0, windowStart: now };
      this.hits.set(ip, entry);
    }

    entry.count += 1;
    if (entry.count > AUTH_THROTTLE_LIMIT) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((entry.windowStart + AUTH_THROTTLE_WINDOW_MS - now) / 1000),
      );
      throw new HttpException(
        `Demasiados intentos de autenticación desde esta IP. Intenta de nuevo en ${retryAfterSec} segundos.`,
        429,
      );
    }
    return true;
  }
}

/**
 * R2.9 — cabeceras de seguridad mínimas de la API (helmet no está en el
 * lockfile ni es instalable offline). Se aplican a TODA respuesta del API:
 *   · X-Content-Type-Options: nosniff — el navegador no reinterpreta tipos;
 *   · X-Frame-Options: SAMEORIGIN — el JSON del API no se incrusta en frames
 *     de otro origen (mismo criterio por defecto que helmet);
 *   · Referrer-Policy: no-referrer — no se filtra el referer a terceros.
 * No altera CORS, cookies ni el contrato de la API.
 */
export function applySecurityHeaders(app: INestApplication): void {
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
}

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
  applySecurityHeaders(app);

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

  // R2.9 — throttle por IP en las rutas de intento de auth (antes de guards).
  app.useGlobalGuards(new AuthThrottleGuard());

  // R2.1 — validación REAL: los DTO de @Body() son clases con class-validator.
  app.useGlobalPipes(createValidationPipe());

  const port = process.env.PORT || 3010;
  await app.listen(port);
  console.log(`[FUSE Control API] Corriendo en http://localhost:${port}/api`);
}

// Arranque solo como proceso principal: los specs importan este módulo para
// reutilizar createValidationPipe()/AuthThrottleGuard() sin levantar el server.
if (require.main === module) {
  bootstrap();
}
