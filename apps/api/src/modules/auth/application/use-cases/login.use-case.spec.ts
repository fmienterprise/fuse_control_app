import { UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { LoginUseCase } from './login.use-case';
import { UserEntity } from '../../domain/entities/user.entity';
import { UserRole } from '@fuse/shared-types';
import { IUserRepositoryPort } from '../../domain/ports/user-repository.port';
import { IPasswordHasherPort } from '../../domain/ports/password-hasher.port';
import { IJwtTokenPort } from '../../domain/ports/jwt-token.port';

describe('LoginUseCase (TDD Unit Tests)', () => {
  let useCase: LoginUseCase;
  let mockUserRepo: jest.Mocked<IUserRepositoryPort>;
  let mockHasher: jest.Mocked<IPasswordHasherPort>;
  let mockTokenService: jest.Mocked<IJwtTokenPort>;

  const mockUser = new UserEntity(
    'usr-uuid-1',
    'samir@fuseapprl.com',
    'Samir FUSE',
    '$argon2id$v=19$m=65536,t=3,p=4$hashedpassword',
    UserRole.OWNER,
    'pin-hash-1',
    0,
    null,
    true,
    new Date(),
  );

  beforeEach(() => {
    mockUserRepo = {
      findByEmail: jest.fn(),
      findById: jest.fn(),
      incrementFailedAttempts: jest.fn(),
      resetFailedAttempts: jest.fn(),
      lockUser: jest.fn(),
    };

    mockHasher = {
      hash: jest.fn(),
      verify: jest.fn(),
    };

    mockTokenService = {
      generateToken: jest.fn(),
      verifyToken: jest.fn(),
    };

    useCase = new LoginUseCase(mockUserRepo, mockHasher, mockTokenService);
  });

  it('debe autenticar exitosamente y retornar token JWT cuando las credenciales son válidas', async () => {
    mockUserRepo.findByEmail.mockResolvedValue(mockUser);
    mockHasher.verify.mockResolvedValue(true);
    mockTokenService.generateToken.mockResolvedValue('jwt.test.token');

    const result = await useCase.execute({
      email: 'samir@fuseapprl.com',
      password: 'CorrectPassword123!',
    });

    expect(result.user.email).toBe('samir@fuseapprl.com');
    expect(result.user.role).toBe(UserRole.OWNER);
    expect(result.token).toBe('jwt.test.token');
    expect(mockUserRepo.resetFailedAttempts).not.toHaveBeenCalled(); // tenía 0
  });

  it('debe rechazar con UnauthorizedException si el usuario no existe', async () => {
    mockUserRepo.findByEmail.mockResolvedValue(null);

    await expect(
      useCase.execute({ email: 'inexistente@fuseapprl.com', password: 'pass' }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('debe rechazar con ForbiddenException si el usuario está inactivo', async () => {
    const inactiveUser = new UserEntity(
      'usr-uuid-2',
      'inactivo@fuseapprl.com',
      'Inactivo',
      'hash',
      UserRole.OPERATOR,
      null,
      0,
      null,
      false, // inactivo
      new Date(),
    );

    mockUserRepo.findByEmail.mockResolvedValue(inactiveUser);

    await expect(
      useCase.execute({ email: 'inactivo@fuseapprl.com', password: 'pass' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('debe incrementar intentos fallidos si la contraseña no coincide', async () => {
    mockUserRepo.findByEmail.mockResolvedValue(mockUser);
    mockHasher.verify.mockResolvedValue(false);
    mockUserRepo.incrementFailedAttempts.mockResolvedValue(1);

    await expect(
      useCase.execute({ email: 'samir@fuseapprl.com', password: 'WrongPassword' }),
    ).rejects.toThrow(UnauthorizedException);

    expect(mockUserRepo.incrementFailedAttempts).toHaveBeenCalledWith('usr-uuid-1');
  });

  it('debe bloquear la cuenta por 15 minutos al llegar a 5 intentos fallidos', async () => {
    mockUserRepo.findByEmail.mockResolvedValue(mockUser);
    mockHasher.verify.mockResolvedValue(false);
    mockUserRepo.incrementFailedAttempts.mockResolvedValue(5);

    await expect(
      useCase.execute({ email: 'samir@fuseapprl.com', password: 'WrongPassword' }),
    ).rejects.toThrow(ForbiddenException);

    expect(mockUserRepo.lockUser).toHaveBeenCalled();
  });

  it('debe rechazar si la cuenta se encuentra actualmente bloqueada por tiempo', async () => {
    const lockedUser = new UserEntity(
      'usr-uuid-3',
      'bloqueado@fuseapprl.com',
      'Bloqueado',
      'hash',
      UserRole.OPERATOR,
      null,
      5,
      new Date(Date.now() + 10 * 60 * 1000), // bloqueado por 10 min más
      true,
      new Date(),
    );

    mockUserRepo.findByEmail.mockResolvedValue(lockedUser);

    await expect(
      useCase.execute({ email: 'bloqueado@fuseapprl.com', password: 'pass' }),
    ).rejects.toThrow(ForbiddenException);
  });
});
