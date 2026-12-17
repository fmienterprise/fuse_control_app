/**
 * Verificación de DNI contra el registro oficial (RENIEC vía APIsPERU).
 *
 * El verificador responde por DNI y su veredicto se cachea: la cuota del
 * proveedor es mensual y acotada, así que un DNI ya consultado no se vuelve
 * a consultar mientras el pedido no cambie de documento.
 */

/** Veredicto del registro oficial para un DNI consultado. */
export type DniValidationStatus = 'VALID' | 'NOT_FOUND';

export interface DniValidationVerdict {
  /** DNI consultado (normalizado: solo dígitos). */
  dni: string;
  status: DniValidationStatus;
  /** Respuesta cruda del registro oficial (null cuando el DNI no existe). */
  payload: unknown | null;
  /** Origen de la consulta (host del proveedor). */
  source: string;
  /** ISO-8601 del momento de la consulta. */
  checkedAt: string;
}

/** Caché de veredictos por DNI: protege la cuota de consultas. */
export interface DniValidationCachePort {
  find(dni: string): Promise<DniValidationVerdict | null>;
  save(verdict: DniValidationVerdict): Promise<void>;
}

/** Verificador oficial de DNI (contrato de la capa de dominio). */
export interface DniValidatorPort {
  /** ¿Hay un verificador configurado (`DNI_LOOKUP_API_URL`)? */
  isConfigured(): boolean;
  validate(dni: string): Promise<DniValidationVerdict>;
}
