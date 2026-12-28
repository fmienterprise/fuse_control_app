import { Inject, Injectable } from '@nestjs/common';
import { AuthUser } from '@fuse/shared-types';
import {
  COURIER_PROBE_PORT,
  CourierProbePort,
  SHALOM_SESSION_PORT,
  ShalomSessionPort,
} from './ports/courier-clients.port';
import {
  SHIPPING_SETTINGS_PORT,
  ShippingSettingsPort,
} from './ports/shipping-settings.port';

/**
 * Importación manual de la sesión Shalom (ruta «SI» del usuario — cero
 * inversión para desbloquear la emisión de guías) y verificación de
 * credenciales con una llamada inocua autenticada por courier (estado HTTP
 * exacto): Shalom GET /auth/me · Olva POST /v1/token (registro oficial) y
 * login de extranet con OLVA_USER/OLVA_PASSWORD. El bloque shalom incluye
 * manualSession {importedAt, valid} de la ruta manual. El valor de la cookie
 * NUNCA se registra en logs ni en la auditoría.
 */
@Injectable()
export class CourierSessionUseCase {
  constructor(
    @Inject(SHALOM_SESSION_PORT) private readonly sessions: ShalomSessionPort,
    @Inject(COURIER_PROBE_PORT) private readonly probes: CourierProbePort,
    @Inject(SHIPPING_SETTINGS_PORT) private readonly settings: ShippingSettingsPort,
  ) {}

  async importSession(cookie: string | undefined, user: AuthUser) {
    return this.sessions.importSession(cookie, user);
  }

  async status() {
    const [shalom, registryToken, extranet] = await Promise.all([
      this.probes.probeSession(),
      this.probes.probeToken(),
      this.probes.probeExtranet(),
    ]);
    const manualSession = await this.sessions.getManualInfo(shalom.ok);
    return {
      shalom: { ...shalom, manualSession },
      olva: { registryToken, extranet },
      shopify: { configured: this.settings.shopifyConfigured() },
    };
  }
}
