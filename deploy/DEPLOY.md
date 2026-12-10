# Publicação do StockMan

```
Browser ──HTTPS──> Vercel (Next.js, repositório stockMan-frontend)
                      │  pedidos do servidor Next.js, com o token e o segredo partilhado
                      ▼
               HTTPS  API_DOMAIN (droplet Digital Ocean)
                      nginx ──> PM2 "stockman-api" (NestJS, porta 4000, só local)
                                   └──> PostgreSQL (no mesmo droplet, só local)
```

O browser nunca chama a API diretamente: todos os pedidos passam pelo servidor Next.js na Vercel.

## 1. Droplet (uma vez)

Pré-requisitos: Node.js 20 ou superior, nginx, git, e o subdomínio da API (`API_DOMAIN`) a apontar para o IP do droplet.

```bash
# PostgreSQL, PM2 e certbot
sudo apt update && sudo apt install -y postgresql certbot python3-certbot-nginx
sudo npm install -g pm2

# Base de dados e utilizador próprios (palavra-passe gerada, guardada só no .env)
DB_PASS=$(openssl rand -hex 24)
sudo -u postgres psql -c "CREATE ROLE stockman LOGIN PASSWORD '$DB_PASS';"
sudo -u postgres psql -c "CREATE DATABASE stockman OWNER stockman;"

# Código
sudo mkdir -p /var/lib/stockman/uploads /var/lib/stockman/mail
git clone git@github.com:hilfontes/stockMan-api.git /srv/stockman-api
```

Criar `/srv/stockman-api/.env` (permissões `chmod 600`):

| Variável | Valor em produção |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | `4000` |
| `DATABASE_URL` | `postgresql://stockman:<DB_PASS>@localhost:5432/stockman?schema=public` |
| `JWT_SECRET` | `openssl rand -hex 48` |
| `JWT_EXPIRES_IN` | `8h` |
| `SECRETS_ENCRYPTION_KEY` | `openssl rand -hex 32` (cifra os segredos 2FA; não mudar depois) |
| `PROXY_SHARED_SECRET` | `openssl rand -hex 32` (o mesmo valor vai para a Vercel) |
| `TRUST_PROXY` | `2` (nginx + Vercel) |
| `ALLOWED_ORIGINS` | URL do frontend na Vercel |
| `FRONTEND_URL` | URL do frontend na Vercel (links nos emails) |
| `UPLOADS_DIR` | `/var/lib/stockman/uploads` |
| `MAIL_DEV_DIR` | `/var/lib/stockman/mail` |
| `APP_TIMEZONE` | `Africa/Luanda` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` | Servidor de email. Sem `SMTP_HOST` os emails ficam em `MAIL_DEV_DIR` e não são enviados. |

Primeira instalação:

```bash
cd /srv/stockman-api
npm ci && npx prisma generate && npx prisma migrate deploy && npm run build
ADMIN_EMAIL=<email do administrador> ADMIN_NAME="<nome>" npm run db:bootstrap   # mostra a palavra-passe uma vez
pm2 start ecosystem.config.cjs && pm2 save && pm2 startup   # seguir a instrução que o pm2 startup mostra

# nginx + HTTPS
sudo cp /srv/stockman-api/deploy/nginx-stockman-api.conf /etc/nginx/sites-available/stockman-api
sudo sed -i 's/API_DOMAIN/<subdomínio da API>/' /etc/nginx/sites-available/stockman-api
sudo ln -s /etc/nginx/sites-available/stockman-api /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d <subdomínio da API>

# Backups diários às 02:00 (ficam em /var/backups/stockman, 14 dias)
sudo mkdir -p /var/backups/stockman && sudo chown postgres /var/backups/stockman
echo "0 2 * * * bash /srv/stockman-api/deploy/backup-db.sh" | sudo crontab -u postgres -
```

Nunca correr `npm run db:seed` em produção: cria dados e palavras-passe de demonstração (recusa-se com `NODE_ENV=production`).

## 2. Vercel (uma vez)

Importar o repositório `hilfontes/stockMan-frontend` (framework Next.js detetado automaticamente). Variáveis de ambiente (Production):

| Variável | Valor |
|---|---|
| `API_URL` | `https://<subdomínio da API>/api/v1` |
| `COOKIE_SECURE` | `true` |
| `API_PROXY_SECRET` | o mesmo valor de `PROXY_SHARED_SECRET` |

Em **Settings › Functions › Region**, escolher a região mais próxima do droplet: cada página faz pedidos à API.

## 3. Atualizações

- Frontend: cada `git push` para `main` publica automaticamente na Vercel.
- API: `bash /srv/stockman-api/deploy/update.sh` no droplet (git pull, dependências, migrações, build e reinício sem perder pedidos).

## 4. Verificações

```bash
pm2 status && pm2 logs stockman-api --lines 50
curl -s -o /dev/null -w "%{http_code}\n" https://<subdomínio da API>/api/v1/auth/me   # 401 = API a responder
```
