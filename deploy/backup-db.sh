#!/usr/bin/env bash
# Backup diário da base de dados (cron do utilizador postgres), guarda os últimos 14 dias.
#   0 2 * * *  bash /srv/stockman-api/deploy/backup-db.sh
set -euo pipefail
BACKUP_DIR="${BACKUP_DIR:-/var/backups/stockman}"
DB_NAME="${DB_NAME:-stockman}"
mkdir -p "$BACKUP_DIR"
pg_dump --format=custom --no-owner "$DB_NAME" > "$BACKUP_DIR/$DB_NAME-$(date +%Y%m%d-%H%M).dump"
find "$BACKUP_DIR" -name "$DB_NAME-*.dump" -mtime +14 -delete
