import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class ListNotificationsQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20;

  @ApiPropertyOptional({ description: 'Só não lidas' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  unread?: boolean;
}

export class SavePreferencesDto {
  @ApiProperty({ description: 'Interruptor geral dos emails de notificação' })
  @IsBoolean()
  emailNotifications!: boolean;

  @ApiProperty({ description: 'Mapa tipo → email ativo (tipos ausentes ficam ativos)', example: { TRANSFER_SUBMITTED: false } })
  @IsObject()
  types!: Record<string, boolean>;
}

export const OUTBOX_STATUSES = ['PENDING', 'SENT', 'FAILED', 'LOGGED'] as const;

export class ListOutboxQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 25;

  @ApiPropertyOptional({ enum: OUTBOX_STATUSES })
  @IsOptional()
  @IsIn(OUTBOX_STATUSES)
  status?: (typeof OUTBOX_STATUSES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  template?: string;

  @ApiPropertyOptional({ description: 'Pesquisa por destinatário ou assunto' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

export const NOTIFICATION_JOBS = ['low-stock-digest', 'lots-expiring', 'lots-expired', 'transit-overdue'] as const;
export type NotificationJob = (typeof NOTIFICATION_JOBS)[number];

export interface NotificationView {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  entityType: string | null;
  entityId: string | null;
  priority: string;
  read: boolean;
  readAt: Date | null;
  emailed: boolean;
  createdAt: Date;
}

export interface PreferenceTypeView {
  type: string;
  label: string;
  email: boolean;
}

export interface PreferencesView {
  email: string;
  emailNotifications: boolean;
  groups: { key: string; label: string; types: PreferenceTypeView[] }[];
}
