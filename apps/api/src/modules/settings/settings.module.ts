import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller';
import { PrismaService } from '../../shared/infrastructure/prisma.service';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [AuthModule],
  controllers: [SettingsController],
  providers: [PrismaService],
})
export class SettingsModule {}
