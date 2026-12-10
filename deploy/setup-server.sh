#!/usr/bin/env bash
# Preparação ÚNICA da droplet (Ubuntu 22.04/24.04) para a API StockMan.
# Corre como root:  API_DOMAIN=stockman-1-2-3-4.sslip.io bash setup-server.sh
#
# Pensado para uma droplet PARTILHADA com outras aplicações: só ACRESCENTA
# (utilizador, base de dados, serviço e site nginx próprios). Não instala pacotes,
# não altera o Node.js, a firewall, nem os outros sites do nginx.
# Idempotente: pode voltar a correr sem perder dados nem segredos.
set -euo pipefail

: "${API_DOMAIN:?Defina API_DOMAIN (ex.: stockman-1-2-3-4.sslip.io ou api.stockman.ao)}"
REPO_URL="${REPO_URL:-https://github.com/hilfontes/stockMan-api.git}"
BRANCH="${BRANCH:-main}"
API_PORT="${API_PORT:-4100}"
APP_USER=stockman
APP_ROOT=/opt/stockman
APP_DIR=$APP_ROOT/api
DATA_DIR=/var/lib/stockman
BACKUP_DIR=/var/backups/stockman
ENV_FILE=$APP_DIR/.env
NGINX_SITE=/etc/nginx/sites-available/stockman-api

log() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

if ss -tln | grep -q ":$API_PORT " && ! systemctl is-active --quiet stockman-api; then
  echo "A porta $API_PORT já está ocupada por outra aplicação. Use API_PORT=..." >&2
  exit 1
fi
for cmd in node npm git psql nginx certbot openssl; do
  command -v $cmd >/dev/null || { echo "Falta '$cmd' na droplet." >&2; exit 1; }
done
node -v | grep -qE '^v(2[0-9]|[3-9][0-9])\.' || { echo "É preciso Node.js 20 ou superior." >&2; exit 1; }

log "Utilizador e pastas da aplicação"
id -u $APP_USER >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash $APP_USER
mkdir -p $APP_ROOT $DATA_DIR/uploads $DATA_DIR/mail
chown -R $APP_USER:$APP_USER $APP_ROOT $DATA_DIR
chmod 750 $DATA_DIR

log "Código ($REPO_URL, ramo $BRANCH)"
if [ ! -d $APP_DIR/.git ]; then
  sudo -u $APP_USER git clone --branch "$BRANCH" "$REPO_URL" $APP_DIR
fi

log "Base de dados e segredos"
if [ ! -f $ENV_FILE ]; then
  DB_PASSWORD=$(openssl rand -hex 24)
  sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockman') THEN
    CREATE ROLE stockman LOGIN PASSWORD '$DB_PASSWORD';
  ELSE
    ALTER ROLE stockman PASSWORD '$DB_PASSWORD';
  END IF;
END \$\$;
SQL
  sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='stockman'" | grep -q 1 \
    || sudo -u postgres createdb -O stockman stockman

  cat > $ENV_FILE <<ENV
NODE_ENV=production
PORT=$API_PORT
# Só local: o acesso é sempre através do nginx
HOST=127.0.0.1
APP_TIMEZONE=Africa/Luanda
DATABASE_URL="postgresql://stockman:$DB_PASSWORD@127.0.0.1:5432/stockman?schema=public"
JWT_SECRET=$(openssl rand -hex 48)
JWT_EXPIRES_IN=8h
# Cifra os segredos 2FA: NUNCA alterar depois de haver utilizadores com 2FA
SECRETS_ENCRYPTION_KEY=$(openssl rand -hex 32)
# Chave exigida pelo nginx (cabeçalho X-StockMan-Proxy-Key); a mesma vai para a Vercel (API_PROXY_SECRET)
PROXY_SHARED_SECRET=$(openssl rand -hex 32)
# nginx + servidor Next.js na Vercel
TRUST_PROXY=2
# URL do frontend na Vercel (actualizar depois do primeiro deploy na Vercel)
ALLOWED_ORIGINS=http://localhost:3000
FRONTEND_URL=http://localhost:3000
UPLOADS_DIR=$DATA_DIR/uploads
# Sem SMTP_HOST os emails ficam gravados em MAIL_DEV_DIR (não são enviados)
MAIL_DEV_DIR=$DATA_DIR/mail
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASSWORD=
MAIL_FROM="StockMan <no-reply@stockman.local>"
ENV
  chown $APP_USER:$APP_USER $ENV_FILE
  chmod 600 $ENV_FILE
fi
PROXY_KEY=$(grep '^PROXY_SHARED_SECRET=' $ENV_FILE | cut -d= -f2)
API_PORT=$(grep '^PORT=' $ENV_FILE | cut -d= -f2)

log "Serviço systemd"
cat > /etc/systemd/system/stockman-api.service <<UNIT
[Unit]
Description=StockMan API (NestJS)
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/node dist/main
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable stockman-api

log "Sudo restrito: o utilizador $APP_USER só pode reiniciar o serviço"
cat > /etc/sudoers.d/stockman-api <<SUDO
$APP_USER ALL=(root) NOPASSWD: /usr/bin/systemctl restart stockman-api, /usr/bin/systemctl status stockman-api
SUDO
chmod 440 /etc/sudoers.d/stockman-api
visudo -cf /etc/sudoers.d/stockman-api

log "Primeiro deploy (dependências, build, migrations)"
sudo -u $APP_USER -H bash $APP_DIR/deploy/deploy.sh --first-run
systemctl restart stockman-api

log "Backups diários da base de dados (02:00, 14 dias)"
mkdir -p $BACKUP_DIR && chown postgres:postgres $BACKUP_DIR && chmod 700 $BACKUP_DIR
cat > /etc/cron.d/stockman-backup <<CRON
0 2 * * * postgres BACKUP_DIR=$BACKUP_DIR bash $APP_DIR/deploy/backup-db.sh
CRON

log "nginx: site próprio para $API_DOMAIN"
LOCATIONS=$(cat <<LOC
    # Ficheiros de importação (3 MB) e imagens de categorias (2 MB)
    client_max_body_size 5m;

    # Toda a API só com a chave partilhada com a Vercel (o browser nunca chama a API)
    location / {
        if (\$http_x_stockman_proxy_key != "$PROXY_KEY") { return 401; }
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
        proxy_pass http://127.0.0.1:$API_PORT;
    }
LOC
)
CERT=/etc/letsencrypt/live/$API_DOMAIN/fullchain.pem
if [ ! -f "$CERT" ]; then
  # Primeiro só HTTP, para o certbot validar o domínio.
  cat > $NGINX_SITE <<NGX
server {
    listen 80;
    listen [::]:80;
    server_name $API_DOMAIN;
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 404; }
}
NGX
  ln -sf $NGINX_SITE /etc/nginx/sites-enabled/stockman-api
  nginx -t && systemctl reload nginx
  certbot certonly --webroot -w /var/www/html -d "$API_DOMAIN" \
    --non-interactive --agree-tos --register-unsafely-without-email \
    --deploy-hook "systemctl reload nginx"
fi
cat > $NGINX_SITE <<NGX
server {
    listen 80;
    listen [::]:80;
    server_name $API_DOMAIN;
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 301 https://\$host\$request_uri; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name $API_DOMAIN;
    ssl_certificate $CERT;
    ssl_certificate_key /etc/letsencrypt/live/$API_DOMAIN/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;

$LOCATIONS
}
NGX
chmod 640 $NGINX_SITE
ln -sf $NGINX_SITE /etc/nginx/sites-enabled/stockman-api
nginx -t && systemctl reload nginx

log "Concluído. API em https://$API_DOMAIN/api/v1"
echo "Próximo passo: criar o Administrador da Plataforma:"
echo "  cd $APP_DIR && sudo -u $APP_USER -H env ADMIN_EMAIL=... ADMIN_NAME=\"...\" npm run db:bootstrap"
