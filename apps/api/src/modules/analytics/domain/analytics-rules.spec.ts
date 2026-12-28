import {
  IGV_DIVISOR,
  SIZE_STATUS_CRITICAL_PCT,
  SIZE_STATUS_HEALTHY_PCT,
  averageOrderValuePen,
  classifySizeStatus,
  emptySizeDistribution,
  netRevenuePen,
  unitsPerOrder,
} from './analytics-rules';

describe('analytics/domain — reglas de negocio del resumen (G-04)', () => {
  describe('classifySizeStatus — clasificación de talla por participación', () => {
    it('una participación de 40% o más es CRITICAL (umbral exacto incluido)', () => {
      expect(classifySizeStatus(40)).toBe('CRITICAL');
      expect(classifySizeStatus(55.5)).toBe('CRITICAL');
    });

    it('una participación de 30% a menos de 40% es HEALTHY (umbral exacto incluido)', () => {
      expect(classifySizeStatus(30)).toBe('HEALTHY');
      expect(classifySizeStatus(39.9)).toBe('HEALTHY');
    });

    it('una participación por debajo de 30% es SLOW', () => {
      expect(classifySizeStatus(29.9)).toBe('SLOW');
      expect(classifySizeStatus(0)).toBe('SLOW');
    });

    it('conserva los umbrales vigentes del contrato (40 / 30)', () => {
      expect(SIZE_STATUS_CRITICAL_PCT).toBe(40);
      expect(SIZE_STATUS_HEALTHY_PCT).toBe(30);
    });
  });

  describe('KPIs derivados', () => {
    it('el ingreso neto se obtiene dividiendo el bruto por 1 + IGV 18%', () => {
      expect(IGV_DIVISOR).toBe(1.18);
      expect(netRevenuePen(1180)).toBeCloseTo(1000, 6);
      expect(netRevenuePen(0)).toBe(0);
    });

    it('el ticket promedio es bruto / pedidos', () => {
      expect(averageOrderValuePen(1180, 10)).toBe(118);
    });

    it('el ticket promedio es 0 con 0 pedidos (sin división por cero)', () => {
      expect(averageOrderValuePen(1180, 0)).toBe(0);
    });

    it('las unidades por pedido son unidades / pedidos', () => {
      expect(unitsPerOrder(45, 10)).toBe(4.5);
    });

    it('las unidades por pedido son 0 con 0 pedidos (sin división por cero)', () => {
      expect(unitsPerOrder(45, 0)).toBe(0);
    });
  });

  describe('emptySizeDistribution — curva de tallas sin ventas', () => {
    it('devuelve S/M/L en 0 con estado NORMAL', () => {
      expect(emptySizeDistribution()).toEqual({
        S: { count: 0, percentage: 0, status: 'NORMAL' },
        M: { count: 0, percentage: 0, status: 'NORMAL' },
        L: { count: 0, percentage: 0, status: 'NORMAL' },
      });
    });

    it('cada invocación devuelve un objeto nuevo (sin estado compartido)', () => {
      const a = emptySizeDistribution();
      const b = emptySizeDistribution();
      expect(a).not.toBe(b);
      a.S.count = 7;
      expect(b.S.count).toBe(0);
    });
  });
});
