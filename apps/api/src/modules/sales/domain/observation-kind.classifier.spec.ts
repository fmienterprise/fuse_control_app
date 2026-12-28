import { classifyObservationKind, ObservationKind } from './observation-kind.classifier';

describe('classifyObservationKind (HU-009)', () => {
  describe('classified kinds', () => {
    it('classifies "unir" observations as UNIR_PEDIDOS', () => {
      expect(classifyObservationKind('unir')).toBe('UNIR_PEDIDOS');
      expect(classifyObservationKind('Favor unir este pedido con el anterior')).toBe(
        'UNIR_PEDIDOS',
      );
    });

    it('classifies "combinar" observations as UNIR_PEDIDOS', () => {
      expect(classifyObservationKind('combinar')).toBe('UNIR_PEDIDOS');
      expect(classifyObservationKind('Combinar paquetes en uno solo')).toBe('UNIR_PEDIDOS');
    });

    it('classifies any other observation as OTRO', () => {
      expect(classifyObservationKind('El cliente pide cambiar la dirección de entrega')).toBe(
        'OTRO',
      );
      expect(classifyObservationKind('Llamar antes de despachar')).toBe('OTRO');
    });
  });

  describe('normalization (minúsculas y sin acentos)', () => {
    it('ignores case', () => {
      expect(classifyObservationKind('COMBINAR paquetes')).toBe('UNIR_PEDIDOS');
      expect(classifyObservationKind('UnIr')).toBe('UNIR_PEDIDOS');
    });

    it('ignores accents in precomposed form', () => {
      expect(classifyObservationKind('Únir el pedido')).toBe('UNIR_PEDIDOS');
      expect(classifyObservationKind('ÚNIR')).toBe('UNIR_PEDIDOS');
    });

    it('ignores accents in decomposed (NFD) form', () => {
      expect(classifyObservationKind('u\u0303nir')).toBe('UNIR_PEDIDOS');
      expect(classifyObservationKind('U\u0301nir el pedido')).toBe('UNIR_PEDIDOS');
    });

    it('stripping accents must not create a false positive', () => {
      // "unión" → "union" (no "unir"); "combinación" → "combinacion" (no "combinar").
      expect(classifyObservationKind('unión de pedidos')).toBe('OTRO');
      expect(classifyObservationKind('Combinación de paquetes')).toBe('OTRO');
    });
  });

  describe('keyword boundaries', () => {
    it('matches the keyword as a substring anywhere in the text', () => {
      expect(classifyObservationKind('reunir con el pedido 123')).toBe('UNIR_PEDIDOS');
      expect(classifyObservationKind('  unir  ')).toBe('UNIR_PEDIDOS');
    });

    it('rejects near-miss keywords', () => {
      expect(classifyObservationKind('uni')).toBe('OTRO');
      expect(classifyObservationKind('combina')).toBe('OTRO');
      expect(classifyObservationKind('combinados')).toBe('OTRO');
      expect(classifyObservationKind('unido')).toBe('OTRO');
    });
  });

  describe('unknown / empty input', () => {
    it('returns OTRO for empty and whitespace-only text', () => {
      expect(classifyObservationKind('')).toBe('OTRO');
      expect(classifyObservationKind('   ')).toBe('OTRO');
    });

    it('returns OTRO for null or undefined instead of throwing (text || "" guard)', () => {
      expect(classifyObservationKind(null)).toBe('OTRO');
      expect(classifyObservationKind(undefined)).toBe('OTRO');
    });

    it('exposes only the two documented kinds', () => {
      const kinds: ObservationKind[] = ['UNIR_PEDIDOS', 'OTRO'];
      expect(kinds).toContain(classifyObservationKind('unir'));
      expect(kinds).toContain(classifyObservationKind('cualquier cosa'));
    });
  });
});
