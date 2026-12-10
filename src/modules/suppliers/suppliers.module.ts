import { Body, Controller, Get, Inject, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsEmail, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationQueryDto, paginate } from '@/shared/application/dtos/pagination.dto';
import { AUDIT_LOG, IAuditLog } from '@/shared/application/ports/audit-log.port';
import { AccessPolicy } from '@/shared/domain/access-policy';
import { AuthContext, RecordStatus } from '@/shared/domain/auth-context';
import { AccessDeniedError, BusinessRuleViolationError, EntityNotFoundError } from '@/shared/domain/errors/domain.error';
import { normalizeCode, optionalText, requiredText } from '@/shared/domain/value-objects/code';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { SupplierPrismaRepository } from './supplier.prisma-repository';
import { ISupplierRepository, SUPPLIER_REPOSITORY, SupplierData } from './supplier.types';

const emptyToUndefined = ({ value }: { value: unknown }) => (value === '' || value === null ? undefined : value);

class UpdateSupplierDto {
  @ApiPropertyOptional() @IsOptional() @Transform(emptyToUndefined) @IsString() @MaxLength(10) code?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(5) @MaxLength(30) nif?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(250) address?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) country?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) province?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) contactName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(({ value }: { value: unknown }) => (value === '' ? null : value)) @IsEmail() email?: string | null;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(365) leadTimeDays?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}

class CreateSupplierDto extends UpdateSupplierDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(150) declare name: string;
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(30) declare nif: string;
}

class SupplierStatusDto {
  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] }) @IsIn(['ACTIVE', 'INACTIVE']) status: RecordStatus;
}

/** CRUD: Super Admin, Admin da UN ou "Gerir Catálogo"; restantes perfis só consultam (UC-S14). */
function assertCanManageSuppliers(actor: AuthContext): void {
  if (actor.role !== 'SUPER_ADMIN' && actor.role !== 'BU_ADMIN' && !actor.permissions.includes('MANAGE_CATALOG')) {
    throw new AccessDeniedError('Não tem permissão para gerir fornecedores');
  }
}

/** UC-S14 — Gerir Fornecedores (versão base: lista, criar, editar, ativar/desativar). */
@Injectable()
export class SupplierUseCases {
  constructor(
    @Inject(SUPPLIER_REPOSITORY) private readonly repo: ISupplierRepository,
    @Inject(AUDIT_LOG) private readonly audit: IAuditLog,
  ) {}

  async list(actor: AuthContext, q: PaginationQueryDto) {
    const organizationId = AccessPolicy.organizationOf(actor);
    const { items, total } = await this.repo.list({ organizationId, search: q.search, status: q.status, page: q.page, pageSize: q.pageSize });
    return paginate(items, total, q);
  }

  async get(actor: AuthContext, id: string) {
    const s = await this.repo.find(AccessPolicy.organizationOf(actor), id);
    if (!s) throw new EntityNotFoundError('Fornecedor', id);
    return s;
  }

  async create(actor: AuthContext, dto: CreateSupplierDto) {
    const organizationId = AccessPolicy.organizationOf(actor);
    assertCanManageSuppliers(actor);
    const data: SupplierData = {
      code: dto.code ? normalizeCode(dto.code, 'O código do fornecedor') : await this.repo.nextCode(organizationId),
      name: requiredText(dto.name, 'O nome'),
      nif: requiredText(dto.nif, 'O NIF', 5).toUpperCase(),
      address: optionalText(dto.address),
      country: optionalText(dto.country),
      province: optionalText(dto.province),
      contactName: optionalText(dto.contactName),
      phone: optionalText(dto.phone),
      email: optionalText(dto.email)?.toLowerCase() ?? null,
      leadTimeDays: dto.leadTimeDays ?? null,
      notes: optionalText(dto.notes),
    };
    const created = await this.repo.create(organizationId, data);
    await this.audit.record({ organizationId, userId: actor.userId, action: 'SUPPLIER_CREATED', entityType: 'Supplier', entityId: created.id, after: created });
    return created;
  }

  async update(actor: AuthContext, id: string, dto: UpdateSupplierDto) {
    const before = await this.get(actor, id);
    assertCanManageSuppliers(actor);
    const data: Partial<SupplierData> = {};
    if (dto.code !== undefined) data.code = normalizeCode(dto.code, 'O código do fornecedor');
    if (dto.name !== undefined) data.name = requiredText(dto.name, 'O nome');
    if (dto.nif !== undefined) data.nif = requiredText(dto.nif, 'O NIF', 5).toUpperCase();
    for (const k of ['address', 'country', 'province', 'contactName', 'phone', 'notes'] as const) {
      if (dto[k] !== undefined) data[k] = optionalText(dto[k]);
    }
    if (dto.email !== undefined) data.email = optionalText(dto.email)?.toLowerCase() ?? null;
    if (dto.leadTimeDays !== undefined) data.leadTimeDays = dto.leadTimeDays;
    const after = await this.repo.update(before.organizationId, id, data);
    await this.audit.record({ organizationId: before.organizationId, userId: actor.userId, action: 'SUPPLIER_UPDATED', entityType: 'Supplier', entityId: id, before, after });
    return after;
  }

  async changeStatus(actor: AuthContext, id: string, status: RecordStatus) {
    const before = await this.get(actor, id);
    assertCanManageSuppliers(actor);
    if (before.status === status) {
      throw new BusinessRuleViolationError(`O fornecedor já está ${status === 'ACTIVE' ? 'ativo' : 'inativo'}`, 'SUPPLIER_ALREADY_IN_STATUS');
    }
    const after = await this.repo.changeStatus(before.organizationId, id, status);
    await this.audit.record({ organizationId: before.organizationId, userId: actor.userId, action: 'SUPPLIER_STATUS_CHANGED', entityType: 'Supplier', entityId: id, before: { status: before.status }, after: { status } });
    return after;
  }
}

@ApiTags('suppliers')
@ApiBearerAuth()
@Controller({ path: 'suppliers', version: '1' })
export class SuppliersController {
  constructor(private readonly uc: SupplierUseCases) {}

  @Get()
  @ApiOperation({ summary: 'UC-S14 — Listar fornecedores da Organização' })
  list(@CurrentUser() actor: AuthContext, @Query() q: PaginationQueryDto) {
    return this.uc.list(actor, q);
  }

  @Get(':id')
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.uc.get(actor, id);
  }

  @Post()
  @ApiOperation({ summary: 'UC-S14 — Novo fornecedor' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: CreateSupplierDto) {
    return this.uc.create(actor, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'UC-S14 A1 — Editar fornecedor' })
  update(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSupplierDto) {
    return this.uc.update(actor, id, dto);
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'UC-S14 A2 — Ativar/desativar' })
  status(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SupplierStatusDto) {
    return this.uc.changeStatus(actor, id, dto.status);
  }
}

@Module({
  controllers: [SuppliersController],
  providers: [SupplierUseCases, { provide: SUPPLIER_REPOSITORY, useClass: SupplierPrismaRepository }],
})
export class SuppliersModule {}
