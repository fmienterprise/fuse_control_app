import {
  Controller,
  Post,
  Get,
  Body,
  Req,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { LoginUseCase } from '../../application/use-cases/login.use-case';
import { VerifyStepUpUseCase } from '../../application/use-cases/verify-step-up.use-case';
import { StepUpVerifyDto, AuthUser } from '@fuse/shared-types';
import { LoginRequestDto } from '../../interface/dto/login-request.dto';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { CurrentUser } from '../decorators/current-user.decorator';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly loginUseCase: LoginUseCase,
    private readonly verifyStepUpUseCase: VerifyStepUpUseCase,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginRequestDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.loginUseCase.execute(dto);

    const isHttps =
      process.env.NODE_ENV === 'production' ||
      request.headers['x-forwarded-proto'] === 'https' ||
      request.secure;

    // Emisión de cookie segura HttpOnly
    response.cookie('fuse_session', result.token, {
      httpOnly: true,
      secure: Boolean(isHttps),
      sameSite: 'lax',
      maxAge: 12 * 60 * 60 * 1000, // 12 horas
      path: '/',
    });

    return {
      user: result.user,
      message: 'Inicio de sesión exitoso en FUSE Control App',
    };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const isHttps =
      process.env.NODE_ENV === 'production' ||
      request.headers['x-forwarded-proto'] === 'https' ||
      request.secure;

    response.clearCookie('fuse_session', {
      httpOnly: true,
      secure: Boolean(isHttps),
      sameSite: 'lax',
      path: '/',
    });
    return { message: 'Sesión cerrada correctamente' };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async getProfile(@CurrentUser() user: AuthUser) {
    return { user };
  }

  @Post('verify-step-up')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async verifyStepUp(
    @CurrentUser() user: AuthUser,
    @Body() dto: StepUpVerifyDto,
  ) {
    return this.verifyStepUpUseCase.execute(user.id, dto);
  }
}
