import { EVIDENCE_MAX_BYTES, EVIDENCE_MAX_FILES } from './evidence-limits';

describe('domain/evidence-limits — política de evidencia de entrega (T8/S13)', () => {
  it('máximo 3 archivos por pedido y 5 MB por archivo', () => {
    expect(EVIDENCE_MAX_FILES).toBe(3);
    expect(EVIDENCE_MAX_BYTES).toBe(5 * 1024 * 1024);
  });
});
