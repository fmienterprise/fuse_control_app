import { MatchStatus } from '@fuse/shared-types';
import { formatReportStatus, isHomologated100 } from './homologation-report';

describe('isHomologated100 — regla de homologación al 100 % del reporte', () => {
  it('true cuando los códigos normalizados coinciden y la fila está MATCH_CONFIRMADO', () => {
    expect(
      isHomologated100({
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        shopifySku: '78787913533550',
        bsaleSku: '78787913533550',
      }),
    ).toBe(true);
  });

  it('true cuando los códigos normalizados coinciden y la fila es AUTO_SKU', () => {
    expect(
      isHomologated100({
        matchStatus: MatchStatus.AUTO_SKU,
        shopifySku: '78735301722510',
        bsaleSku: '78735301722510',
      }),
    ).toBe(true);
  });

  it('normaliza espacios, guiones y mayúsculas antes de comparar', () => {
    expect(
      isHomologated100({
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        shopifySku: ' 7878-7913 533550 ',
        bsaleSku: '78787913533550',
      }),
    ).toBe(true);
  });

  it('false aunque el estado esté confirmado si los códigos difieren', () => {
    expect(
      isHomologated100({
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        shopifySku: 'SKU-SOLO-EN-WEB',
        bsaleSku: '787879154001',
      }),
    ).toBe(false);
  });

  it('false cuando falta el código en la web o en BSale', () => {
    expect(
      isHomologated100({
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        shopifySku: null,
        bsaleSku: '787879154001',
      }),
    ).toBe(false);
    expect(
      isHomologated100({
        matchStatus: MatchStatus.AUTO_SKU,
        shopifySku: '787879154001',
        bsaleSku: null,
      }),
    ).toBe(false);
  });

  it('false si el estado no está homologado (REVIEW_REQUIRED) aunque los códigos coincidan', () => {
    expect(
      isHomologated100({
        matchStatus: MatchStatus.REVIEW_REQUIRED,
        shopifySku: '787879154001',
        bsaleSku: '787879154001',
      }),
    ).toBe(false);
  });
});

describe('formatReportStatus — estado legible por fila en el CSV', () => {
  it('"Sin código en la web" cuando falta el SKU de Shopify', () => {
    expect(
      formatReportStatus({
        matchStatus: MatchStatus.REVIEW_REQUIRED,
        shopifySku: null,
        bsaleSku: '787879154001',
      }),
    ).toBe('Sin código en la web');
  });

  it('"Homologada" para MATCH_CONFIRMADO homologada al 100 %', () => {
    expect(
      formatReportStatus({
        matchStatus: MatchStatus.MATCH_CONFIRMADO,
        shopifySku: '78735298820682',
        bsaleSku: '78735298820682',
      }),
    ).toBe('Homologada');
  });

  it('"Emparejada por SKU" para AUTO_SKU homologada al 100 %', () => {
    expect(
      formatReportStatus({
        matchStatus: MatchStatus.AUTO_SKU,
        shopifySku: '78735298820683',
        bsaleSku: '78735298820683',
      }),
    ).toBe('Emparejada por SKU');
  });

  it('"Por confirmar" cuando hay discrepancia entre los códigos', () => {
    expect(
      formatReportStatus({
        matchStatus: MatchStatus.REVIEW_REQUIRED,
        shopifySku: 'SKU-SOLO-EN-WEB',
        bsaleSku: '787879154001',
      }),
    ).toBe('Por confirmar');
  });

  it('"Por confirmar" cuando el código web existe pero falta el de BSale', () => {
    expect(
      formatReportStatus({
        matchStatus: MatchStatus.REVIEW_REQUIRED,
        shopifySku: '787879154001',
        bsaleSku: null,
      }),
    ).toBe('Por confirmar');
  });
});
