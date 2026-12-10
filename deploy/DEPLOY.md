# Publicação do StockMan

```
Browser ──HTTPS──> Vercel (Next.js, repositório stockMan-frontend)
                      │  pedidos do servidor Next.js com o token e a chave X-StockMan-Proxy-Key
                      ▼
               HTTPS  API_DOMAIN (droplet Digital Ocean)
                      nginx (recusa pedidos sem a chave) ──> stockman-api.service (NestJS, 127.0.0.1:4100)
                                                                └──> PostgreSQL (local)
```

O browser nunca chama a API diretamente: todos os pedidos passam pelo servidor Next.js na Vercel,
e o nginx recusa (401) qualquer pedido sem a chave partilhada.

A droplet é partilhada com outras aplicações (LADHA, etc.): a instalação só acrescenta um utilizador
`stockman`, a base de dados `stockman`, o serviço `stockman-api` e o site nginx `stockman-api`.

## 1. Droplet (uma vez)

Pré-requisitos já presentes na droplet: Node.js 20+, PostgreSQL, nginx, certbot e git.
Sem domínio próprio usa-se o sslip.io (`stockman-<ip com hífenes>.sslip.io` aponta para o IP).

```bash
curl -fsSL https://raw.githubusercontent.com/hilfontes/stockMan-api/main/deploy/setup-server.sh -o /root/stockman-setup.sh
API_DOMAIN=stockman-165-245-212-60.sslip.io bash /root/stockman-setup.sh
```

O script:
- cria o utilizador `stockman`, as pastas `/opt/stockman/api` (código) e `/var/lib/stockman` (imagens, emails);
- cria a base de dados e o `/opt/stockman/api/.env` (permissões 600) com segredos gerados;
- instala o serviço systemd `stockman-api` (porta 4100, só local);
- faz o primeiro build e aplica as migrações;
- agenda o backup diário da base de dados (02:00, 14 dias, em `/var/backups/stockman`);
- cria o site nginx com certificado HTTPS do Let's Encrypt.

Depois, criar o Administrador da Plataforma (a palavra-passe é mostrada uma única vez):

```bash
cd /opt/stockman/api && sudo -u stockman -H env ADMIN_EMAIL=<email> ADMIN_NAME="<nome>" npm run db:bootstrap
```

Nunca correr `npm run db:seed` em produção: cria dados e palavras-passe de demonstração (recusa-se com `NODE_ENV=production`).

## 2. Vercel (uma vez)

Importar o repositório `hilfontes/stockMan-frontend` (Next.js é detetado automaticamente). Variáveis de ambiente:

| Variável | Valor |
|---|---|
| `API_URL` | `https://<API_DOMAIN>/api/v1` |
| `COOKIE_SECURE` | `true` |
| `API_PROXY_SECRET` | o valor de `PROXY_SHARED_SECRET` em `/opt/stockman/api/.env` |

Depois do primeiro deploy, pôr o URL da Vercel em `ALLOWED_ORIGINS` e `FRONTEND_URL` no `.env` da API
(links dos emails) e reiniciar: `systemctl restart stockman-api`.

## 3. Email (opcional)

Preencher `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` e `MAIL_FROM` no `.env`
e reiniciar o serviço. Sem `SMTP_HOST` os emails ficam em `/var/lib/stockman/mail` e não são enviados.

## 4. Atualizações

- Frontend: cada `git push` para `main` publica automaticamente na Vercel.
- API: `sudo -u stockman -H bash /opt/stockman/api/deploy/deploy.sh` (git pull, dependências, build, migrações e reinício).

## 5. Verificações

```bash
systemctl status stockman-api
journalctl -u stockman-api -n 100 --no-pager
curl -s -o /dev/null -w "%{http_code}\n" https://<API_DOMAIN>/api/v1/auth/me   # 401 do nginx (sem chave)
```
