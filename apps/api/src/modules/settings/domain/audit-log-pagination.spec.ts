import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  normalizeAuditLogPagination,
} from './audit-log-pagination';

describe('Dominio — paginación del registro de auditoría (GET settings/audit)', () => {
  it('sin parámetros usa los mismos defaults que el contrato HTTP (página 1, 25 por página)', () => {
    expect(normalizeAuditLogPagination(undefined, undefined)).toEqual({
      page: 1,
      pageSize: DEFAULT_PAGE_SIZE,
    });
    expect(DEFAULT_PAGE_SIZE).toBe(25);
    expect(MAX_PAGE_SIZE).toBe(100);
  });

  it('acepta los crudos de la query tal cual los envía el navegador', () => {
    expect(normalizeAuditLogPagination('3', '50')).toEqual({
      page: 3,
      pageSize: 50,
    });
    expect(normalizeAuditLogPagination('1', '100')).toEqual({
      page: 1,
      pageSize: 100,
    });
  });

  it('page nunca baja de 1 (0, negativos y no numéricos caen a la página 1)', () => {
    expect(normalizeAuditLogPagination('0', '25').page).toBe(1);
    expect(normalizeAuditLogPagination('-4', '25').page).toBe(1);
    expect(normalizeAuditLogPagination('abc', '25').page).toBe(1);
    expect(normalizeAuditLogPagination('', '25').page).toBe(1);
  });

  it('pageSize se acota a [1, 100] y el default aplica ante crudo vacío o no numérico', () => {
    expect(normalizeAuditLogPagination('1', '1000').pageSize).toBe(100);
    expect(normalizeAuditLogPagination('1', '101').pageSize).toBe(100);
    expect(normalizeAuditLogPagination('1', '-5').pageSize).toBe(1);
    expect(normalizeAuditLogPagination('1', '0').pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(normalizeAuditLogPagination('1', '').pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(normalizeAuditLogPagination('1', 'abc').pageSize).toBe(DEFAULT_PAGE_SIZE);
  });

  it('conserva el comportamiento previo exacto: los valores no enteros no se redondean', () => {
    // El controlador original pasaba el crudo a Prisma sin redondear; el
    // contrato HTTP no cambia con la extracción al dominio.
    expect(normalizeAuditLogPagination('2.5', '25')).toEqual({
      page: 2.5,
      pageSize: 25,
    });
  });

  it('devuelve siempre un objeto plano con las claves page y pageSize', () => {
    const result = normalizeAuditLogPagination('2', '10');
    expect(Object.keys(result)).toEqual(['page', 'pageSize']);
    expect(typeof result.page).toBe('number');
    expect(typeof result.pageSize).toBe('number');
  });
});
