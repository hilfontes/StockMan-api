/**
 * Arranque de uma instalação nova (produção): cria o Administrador da Plataforma, se ainda não
 * existir nenhum. Não cria dados de demonstração; as Organizações criam-se depois na aplicação.
 *
 *   ADMIN_EMAIL=...  ADMIN_NAME="..."  [ADMIN_PASSWORD=...]  npm run db:bootstrap
 *
 * Sem ADMIN_PASSWORD é gerada uma palavra-passe forte, mostrada uma única vez.
 */
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { randomInt } from 'node:crypto';

const prisma = new PrismaClient();

function generatePassword(): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!@#$%&*?'];
  const all = sets.join('');
  const chars = sets.map((set) => set[randomInt(set.length)]);
  while (chars.length < 20) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

async function main(): Promise<void> {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const name = process.env.ADMIN_NAME?.trim() || 'Administrador da Plataforma';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Defina ADMIN_EMAIL com um email válido.');

  const existing = await prisma.user.count({ where: { role: 'PLATFORM_ADMIN' } });
  if (existing > 0) {
    console.log(`• Já existe ${existing} Administrador(es) da Plataforma: nada a fazer.`);
    return;
  }

  const password = process.env.ADMIN_PASSWORD || generatePassword();
  await prisma.user.create({
    data: {
      email,
      name,
      role: 'PLATFORM_ADMIN',
      status: 'ACTIVE',
      permissions: [],
      allStockPoints: true,
      passwordHash: await bcrypt.hash(password, 12),
      passwordChangedAt: new Date(),
    },
  });
  console.log(`• Administrador da Plataforma criado: ${email}`);
  if (!process.env.ADMIN_PASSWORD) console.log(`  Palavra-passe (mostrada só agora, guarde-a e altere-a no primeiro acesso): ${password}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
