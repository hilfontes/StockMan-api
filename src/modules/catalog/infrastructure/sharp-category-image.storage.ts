import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { InvalidDataError } from '@/shared/domain/errors/domain.error';
import { ICategoryImageStorage, ImageSize } from '../domain/catalog-repository.interfaces';

const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);
const MIN_SIZE = 200;
const SIZES: Record<Exclude<ImageSize, 'original'>, number> = { sm: 96, md: 192 };
const KEY_RE = /^[0-9a-f-]{36}$/;

/**
 * UC-S04 passo 7 — guarda a imagem (normalizada para WebP) e miniaturas 96×96 e 192×192
 * em UPLOADS_DIR/<organizationId>/categories/.
 */
@Injectable()
export class SharpCategoryImageStorage implements ICategoryImageStorage {
  private readonly root: string;

  constructor(config: ConfigService) {
    this.root = resolve(config.get<string>('UPLOADS_DIR', './uploads'));
  }

  private dir(organizationId: string): string {
    if (!KEY_RE.test(organizationId)) throw new InvalidDataError('Organização inválida');
    return join(this.root, organizationId, 'categories');
  }

  async store(organizationId: string, file: Buffer): Promise<string> {
    let meta: sharp.Metadata;
    try {
      meta = await sharp(file).metadata();
    } catch {
      throw new InvalidDataError('O ficheiro não é uma imagem válida', 'INVALID_IMAGE');
    }
    if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) {
      throw new InvalidDataError('Formatos aceites: JPG, PNG ou WebP', 'INVALID_IMAGE_FORMAT');
    }
    if ((meta.width ?? 0) < MIN_SIZE || (meta.height ?? 0) < MIN_SIZE) {
      throw new InvalidDataError(`A imagem deve ter pelo menos ${MIN_SIZE}×${MIN_SIZE} px`, 'IMAGE_TOO_SMALL');
    }

    const key = randomUUID();
    const dir = this.dir(organizationId);
    await mkdir(dir, { recursive: true });
    const base = sharp(file).rotate(); // respeita orientação EXIF
    await base.clone().webp({ quality: 85 }).toFile(join(dir, `${key}.webp`));
    for (const [name, px] of Object.entries(SIZES)) {
      await base.clone().resize(px, px, { fit: 'cover', position: 'attention' }).webp({ quality: 80 }).toFile(join(dir, `${key}-${name}.webp`));
    }
    return key;
  }

  async read(organizationId: string, key: string, size: ImageSize): Promise<{ data: Buffer; contentType: string } | null> {
    if (!KEY_RE.test(key)) return null;
    const file = join(this.dir(organizationId), size === 'original' ? `${key}.webp` : `${key}-${size}.webp`);
    try {
      return { data: await readFile(file), contentType: 'image/webp' };
    } catch {
      return null;
    }
  }

  async remove(organizationId: string, key: string): Promise<void> {
    if (!KEY_RE.test(key)) return;
    const dir = this.dir(organizationId);
    await Promise.all(
      [`${key}.webp`, `${key}-sm.webp`, `${key}-md.webp`].map((f) => rm(join(dir, f), { force: true })),
    );
  }
}
