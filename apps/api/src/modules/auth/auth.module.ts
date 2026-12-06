import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './infrastructure/controllers/auth.controller';
import { LoginUseCase } from './application/use-cases/login.use-case';
import { VerifyStepUpUseCase } from './application/use-cases/verify-step-up.use-case';
import { USER_REPOSITORY_PORT } from './domain/ports/user-repository.port';
import { PASSWORD_HASHER_PORT } from './domain/ports/password-hasher.port';
import { JWT_TOKEN_PORT } from './domain/ports/jwt-token.port';
import { PrismaUserRepositoryAdapter } from './infrastructure/adapters/prisma-user-repository.adapter';
import { Argon2PasswordHasherAdapter } from './infrastructure/adapters/argon2-password-hasher.adapter';
import { JwtTokenAdapter } from './infrastructure/adapters/jwt-token.adapter';
import { JwtAuthGuard } from './infrastructure/guards/jwt-auth.guard';
import { RolesGuard } from './infrastructure/guards/roles.guard';
import { PrismaService } from '../../shared/infrastructure/prisma.service';

@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => {
        const secret = process.env.JWT_SECRET?.trim();
        if (!secret) {
          throw new Error(
            'AuthModule: la variable de entorno JWT_SECRET es obligatoria y no está configurada.',
          );
        }
        return {
          secret,
          signOptions: { expiresIn: '12h' },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [
    PrismaService,
    LoginUseCase,
    VerifyStepUpUseCase,
    JwtAuthGuard,
    RolesGuard,
    {
      provide: USER_REPOSITORY_PORT,
      useClass: PrismaUserRepositoryAdapter,
    },
    {
      provide: PASSWORD_HASHER_PORT,
      useClass: Argon2PasswordHasherAdapter,
    },
    {
      provide: JWT_TOKEN_PORT,
      useClass: JwtTokenAdapter,
    },
  ],
  exports: [
    JwtAuthGuard,
    RolesGuard,
    JWT_TOKEN_PORT,
    USER_REPOSITORY_PORT,
    PrismaService,
  ],
})
export class AuthModule {}
