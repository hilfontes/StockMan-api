#!/usr/bin/env bash
# Atualiza a API no droplet: código do GitHub, dependências, migrações, build e reinício.
#   bash /srv/stockman-api/deploy/update.sh
set -euo pipefail
APP_DIR="${APP_DIR:-/srv/stockman-api}"
cd "$APP_DIR"
git pull --ff-only
npm ci --no-audit --no-fund
npx prisma generate
npx prisma migrate deploy
npm run build
pm2 startOrReload ecosystem.config.cjs --update-env
pm2 save
echo "API atualizada: $(git -C "$APP_DIR" log -1 --format='%h %s')"
