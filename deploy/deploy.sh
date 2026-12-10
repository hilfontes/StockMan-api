#!/usr/bin/env bash
# Actualiza a API a partir do GitHub (ramo main) e reinicia o serviço.
# Na droplet:  sudo -u stockman -H bash /opt/stockman/api/deploy/deploy.sh
set -euo pipefail

APP_DIR=/opt/stockman/api
BRANCH="${BRANCH:-main}"
cd "$APP_DIR"

echo "==> git pull ($BRANCH)"
git fetch --quiet origin "$BRANCH"
git reset --hard "origin/$BRANCH"

echo "==> npm ci"
npm ci --no-audit --no-fund

echo "==> prisma generate"
npx prisma generate

echo "==> build"
npm run build

echo "==> migrations"
npx prisma migrate deploy

if [ "${1:-}" = "--first-run" ]; then
  exit 0 # o setup-server.sh reinicia o serviço no fim
fi

echo "==> restart"
sudo /usr/bin/systemctl restart stockman-api
sleep 3
sudo /usr/bin/systemctl status stockman-api | head -5 || true
