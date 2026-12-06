export const SHALOM_SESSION_STATUS_URL = '/api/shipping/couriers/session';

export interface ShalomSessionState {
  importedAt?: string | null;
  valid?: boolean;
}

export const SHALOM_IMPORT_GUIDANCE = {
  title: 'Importar sesión Shalom',
  steps: [
    'Inicia sesión en pro.shalom.pe con tu Chromium real (el navegador que usas a diario).',
    'Con la extensión FUSE × Shalom activa, comparte esa sesión con FUSE (1 clic).',
    'Vuelve aquí y pulsa «Verificar sesión» para confirmar que FUSE la ve activa.',
  ],
  fallbackLabel: 'Abrir navegador local (respaldo manual)',
  fallbackHint:
    'Solo para equipos con navegador local: abre una ventana donde tú completas el login. No es el camino recomendado.',
} as const;

export interface ShalomImportDeps {
  fetchFn: (url: string, init?: { credentials?: 'include' }) => Promise<{
    ok: boolean;
    json: () => Promise<any>;
  }>;
}

/** Read-only session status refresh (existing endpoint). Returns null if unknown. */
export async function refreshShalomSessionStatus(
  deps: ShalomImportDeps,
): Promise<ShalomSessionState | null> {
  try {
    const res = await deps.fetchFn(SHALOM_SESSION_STATUS_URL, { credentials: 'include' });
    if (!res.ok) return null;
    const data = await res.json();
    return (data?.shalom?.manualSession as ShalomSessionState | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * Primary «Importar sesión Shalom» action: opens the guided flow and checks
 * the current session. It never triggers the headless server-side capture.
 */
export async function startShalomImport(
  deps: ShalomImportDeps & { openGuide: () => void },
): Promise<ShalomSessionState | null> {
  deps.openGuide();
  return refreshShalomSessionStatus(deps);
}
