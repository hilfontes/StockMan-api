import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Paginated, PaginationQueryDto } from '@/shared/application/dtos/pagination.dto';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { Roles } from '@/shared/presentation/decorators/roles.decorator';
import { BusinessUnitListRow } from '../domain/business-unit-repository.interface';
import {
  BusinessUnitResponseDto,
  ChangeStatusDto,
  CreateBusinessUnitDto,
  UpdateBusinessUnitDto,
} from '../application/dtos/business-unit.dtos';
import {
  ChangeBusinessUnitStatusUseCase,
  CreateBusinessUnitUseCase,
  GetBusinessUnitUseCase,
  ListBusinessUnitsUseCase,
  UpdateBusinessUnitUseCase,
} from '../application/use-cases/business-unit.use-cases';

@ApiTags('business-units')
@ApiBearerAuth()
@Controller({ path: 'business-units', version: '1' })
export class BusinessUnitsController {
  constructor(
    private readonly createUc: CreateBusinessUnitUseCase,
    private readonly updateUc: UpdateBusinessUnitUseCase,
    private readonly statusUc: ChangeBusinessUnitStatusUseCase,
    private readonly listUc: ListBusinessUnitsUseCase,
    private readonly getUc: GetBusinessUnitUseCase,
  ) {}

  @Get()
  @ApiOperation({ summary: 'UC-S01 — Listar Unidades de Negócio' })
  list(@CurrentUser() actor: AuthContext, @Query() query: PaginationQueryDto): Promise<Paginated<BusinessUnitListRow>> {
    return this.listUc.execute(actor, query);
  }

  @Post()
  @Roles('SUPER_ADMIN')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'UC-S01 — Criar Unidade de Negócio' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: CreateBusinessUnitDto): Promise<BusinessUnitResponseDto> {
    return this.createUc.execute(actor, dto);
  }

  @Get(':id')
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<BusinessUnitResponseDto> {
    return this.getUc.execute(actor, id);
  }

  @Patch(':id')
  @Roles('SUPER_ADMIN', 'BU_ADMIN')
  @ApiOperation({ summary: 'UC-S01 A1 — Editar Unidade de Negócio' })
  update(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBusinessUnitDto,
  ): Promise<BusinessUnitResponseDto> {
    return this.updateUc.execute(actor, id, dto);
  }

  @Patch(':id/status')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'UC-S01 A2/A3 — Desativar / reativar' })
  status(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeStatusDto,
  ): Promise<BusinessUnitResponseDto> {
    return this.statusUc.execute(actor, id, dto.status);
  }
}
