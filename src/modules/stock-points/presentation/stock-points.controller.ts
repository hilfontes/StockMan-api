import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Paginated } from '@/shared/application/dtos/pagination.dto';
import { AuthContext } from '@/shared/domain/auth-context';
import { CurrentUser } from '@/shared/presentation/decorators/current-user.decorator';
import { Roles } from '@/shared/presentation/decorators/roles.decorator';
import { ChangeStatusDto } from '@/modules/business-units/application/dtos/business-unit.dtos';
import { StockPointListRow } from '../domain/stock-point-repository.interface';
import {
  CreateStockPointDto,
  ListStockPointsQueryDto,
  StockPointResponseDto,
  UpdateStockPointDto,
} from '../application/dtos/stock-point.dtos';
import {
  ChangeStockPointStatusUseCase,
  CreateStockPointUseCase,
  GetStockPointUseCase,
  ListStockPointsUseCase,
  UpdateStockPointUseCase,
} from '../application/use-cases/stock-point.use-cases';

@ApiTags('stock-points')
@ApiBearerAuth()
@Controller({ path: 'stock-points', version: '1' })
export class StockPointsController {
  constructor(
    private readonly createUc: CreateStockPointUseCase,
    private readonly updateUc: UpdateStockPointUseCase,
    private readonly statusUc: ChangeStockPointStatusUseCase,
    private readonly listUc: ListStockPointsUseCase,
    private readonly getUc: GetStockPointUseCase,
  ) {}

  @Get()
  @ApiOperation({ summary: 'UC-S02 — Listar Pontos de Stock' })
  list(@CurrentUser() actor: AuthContext, @Query() query: ListStockPointsQueryDto): Promise<Paginated<StockPointListRow>> {
    return this.listUc.execute(actor, query);
  }

  @Post()
  @Roles('SUPER_ADMIN', 'BU_ADMIN')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'UC-S02 — Criar Ponto de Stock' })
  create(@CurrentUser() actor: AuthContext, @Body() dto: CreateStockPointDto): Promise<StockPointResponseDto> {
    return this.createUc.execute(actor, dto);
  }

  @Get(':id')
  get(@CurrentUser() actor: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<StockPointResponseDto> {
    return this.getUc.execute(actor, id);
  }

  @Patch(':id')
  @Roles('SUPER_ADMIN', 'BU_ADMIN')
  @ApiOperation({ summary: 'UC-S02 A1 — Editar Ponto de Stock' })
  update(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateStockPointDto,
  ): Promise<StockPointResponseDto> {
    return this.updateUc.execute(actor, id, dto);
  }

  @Patch(':id/status')
  @Roles('SUPER_ADMIN', 'BU_ADMIN')
  @ApiOperation({ summary: 'UC-S02 A3 — Desativar / reativar' })
  status(
    @CurrentUser() actor: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeStatusDto,
  ): Promise<StockPointResponseDto> {
    return this.statusUc.execute(actor, id, dto.status);
  }
}
