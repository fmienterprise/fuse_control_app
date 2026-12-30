import { IsNotEmpty, IsString } from 'class-validator';

/**
 * R2.1 — DTO REAL de `POST /api/auth/login`.
 *
 * El contrato vivía como `interface LoginRequestDto` en `@fuse/shared-types`
 * (packages/shared-types/src/index.ts:77): las interfaces se borran en
 * runtime, el metatype que recibía el ValidationPipe global era `Object` y
 * Nest saltaba la validación — cualquier campo desconocido o tipo incorrecto
 * llegaba al caso de uso.
 *
 * SPLIT DTO (decisión documentada): la INTERFACE se queda en
 * `@fuse/shared-types` para el FRONT (la app web importa tipos de ese paquete
 * y no se rompe); la CLASE vive en la API y es la que `@Body()` declara en
 * `auth.controller.ts`, de modo que el pipe valida de verdad.
 *
 * Forma 1:1 con la interface: `email` y `password` son strings obligatorios.
 * No se añade `@IsEmail()` para conservar el contrato actual: un correo mal
 * formado (pero string) sigue respondiendo 401 Credenciales inválidas desde
 * el caso de uso, no un 400 del pipe.
 */
export class LoginRequestDto {
  @IsString()
  @IsNotEmpty()
  email: string;

  @IsString()
  @IsNotEmpty()
  password: string;
}
