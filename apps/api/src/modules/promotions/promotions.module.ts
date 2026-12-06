import { Module } from '@nestjs/common';
import { PromotionsController } from './infrastructure/promotions.controller';
import { PromotionScheduler } from './infrastructure/promotion-scheduler';
import { PrismaService } from '../../shared/infrastructure/prisma.service';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [AuthModule],
  controllers: [PromotionsController],
  providers: [PrismaService, PromotionScheduler],
  exports: [PromotionScheduler],
})
export class PromotionsModule {}
