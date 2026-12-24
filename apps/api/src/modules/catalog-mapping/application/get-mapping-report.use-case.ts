import { Inject, Injectable } from '@nestjs/common';
import { formatReportStatus, isHomologated100 } from '../domain/homologation-report';
import {
  VARIANT_MAPPING_REPOSITORY_PORT,
  VariantMappingRepositoryPort,
} from './ports/variant-mapping.port';

export interface MappingReport {
  /** CSV UTF-8 con BOM listo para devolver como body. */
  csv: string;
  /** Nombre del archivo sugerido (attachment). */
  filename: string;
}

function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Reporte CSV de homologación de SKUs (GET /catalog-mappings/report): bloque
 * de resumen con los conteos al 100 % y detalle por variante con su estado
 * legible. Las cabeceras HTTP del attachment las fija el controlador.
 */
@Injectable()
export class GetMappingReportUseCase {
  constructor(
    @Inject(VARIANT_MAPPING_REPOSITORY_PORT)
    private readonly repository: VariantMappingRepositoryPort,
  ) {}

  async execute(): Promise<MappingReport> {
    const rows = await this.repository.findAllOrderedByProductName();

    let homologatedCount = 0;
    let discrepancyCount = 0;
    for (const row of rows) {
      if (isHomologated100(row)) {
        homologatedCount++;
      } else {
        discrepancyCount++;
      }
    }

    const lines: string[] = [
      'Resumen,Conteo',
      `Variantes homologadas al 100 %,${homologatedCount}`,
      `Variantes con código faltante o con discrepancia,${discrepancyCount}`,
      '',
      'Producto,Talla,Código BSale,Código web,Estado,Variante web (id)',
    ];

    for (const row of rows) {
      lines.push(
        [
          escapeCsvCell(row.productName),
          escapeCsvCell(row.size),
          escapeCsvCell(row.bsaleSku),
          escapeCsvCell(row.shopifySku ?? ''),
          escapeCsvCell(formatReportStatus(row)),
          escapeCsvCell(row.shopifyVariantId),
        ].join(','),
      );
    }

    const csv = `\uFEFF${lines.join('\n')}\n`;
    const today = new Date().toISOString().slice(0, 10);
    const filename = `homologacion-sku-${today}.csv`;

    return { csv, filename };
  }
}
