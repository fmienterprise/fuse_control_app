import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../shared/infrastructure/prisma.service';
import {
  CreateOrderObservationInput,
  IOrderJournalReadPort,
  OrderAuditTrailRow,
  OrderJournalReadRow,
  OrderObservationReadRow,
} from '../application/order-observations.service';

/**
 * G-03 — adaptador de observaciones/pedido: traduce el puerto de la
 * aplicación a EXACTAMENTE las consultas Prisma que hacía
 * `order-observations.service.ts` (mismos argumentos, mismo orden, mismo
 * `take`): la extracción no cambia filas, orden ni límites.
 */
@Injectable()
export class OrderJournalReadAdapter implements IOrderJournalReadPort {
  constructor(private readonly prisma: PrismaService) {}

  findOrderById(id: string): Promise<OrderJournalReadRow | null> {
    return this.prisma.orderJournal.findUnique({ where: { id } });
  }

  listObservations(orderId: string): Promise<OrderObservationReadRow[]> {
    return this.prisma.orderObservation.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
    });
  }

  listAllObservations(orderId: string): Promise<OrderObservationReadRow[]> {
    return this.prisma.orderObservation.findMany({ where: { orderId } });
  }

  createObservation(data: CreateOrderObservationInput): Promise<OrderObservationReadRow> {
    return this.prisma.orderObservation.create({ data });
  }

  findObservation(
    where: { id: string; orderId: string },
  ): Promise<OrderObservationReadRow | null> {
    return this.prisma.orderObservation.findFirst({ where });
  }

  findObservationByContent(
    where: { orderId: string; kind: string; text: string },
  ): Promise<OrderObservationReadRow | null> {
    return this.prisma.orderObservation.findFirst({ where });
  }

  deleteObservation(id: string): Promise<OrderObservationReadRow> {
    return this.prisma.orderObservation.delete({ where: { id } });
  }

  listAuditTrail(targetRef: string, limit: number): Promise<OrderAuditTrailRow[]> {
    return this.prisma.auditLog.findMany({
      where: { targetRef },
      // Join con users: el «quién» del historial es la persona real de la
      // sesión (fallback: el rol registrado, nunca el código de acción).
      include: { user: true },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }
}
