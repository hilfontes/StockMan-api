import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'test', 'production').default('development'),
  PORT: Joi.number().default(4000),
  // Interface de rede (produção: 127.0.0.1, atrás do nginx); vazio = todas
  HOST: Joi.string().allow('').optional(),
  DATABASE_URL: Joi.string().uri({ scheme: ['postgresql', 'postgres'] }).required(),
  JWT_SECRET: Joi.string().min(32).required(),
  JWT_EXPIRES_IN: Joi.string().default('8h'),
  ALLOWED_ORIGINS: Joi.string().default('http://localhost:3000'),
  FRONTEND_URL: Joi.string().uri().default('http://localhost:3000'),
  UPLOADS_DIR: Joi.string().default('./uploads'),
  // ── Fase 4 ──
  // Proxy de confiança para X-Forwarded-For (IP real do browser na auditoria): 'loopback', lista de IPs/sub-redes ou nº de saltos
  TRUST_PROXY: Joi.string().default('loopback'),
  // Segredo partilhado com o servidor Next.js (API_PROXY_SECRET): sem ele o X-Forwarded-For não é aceite
  PROXY_SHARED_SECRET: Joi.string().min(32).allow('').optional(),
  // Fuso horário das tarefas agendadas e das datas nos relatórios/emails
  APP_TIMEZONE: Joi.string().default('Africa/Luanda'),
  // Email (sem SMTP_HOST os emails são gravados em MAIL_DEV_DIR)
  SMTP_HOST: Joi.string().allow('').optional(),
  SMTP_PORT: Joi.number().default(587),
  SMTP_SECURE: Joi.boolean().default(false),
  SMTP_USER: Joi.string().allow('').optional(),
  SMTP_PASSWORD: Joi.string().allow('').optional(),
  MAIL_FROM: Joi.string().default('StockMan <no-reply@stockman.local>'),
  MAIL_DEV_DIR: Joi.string().default('./var/mail'),
  // Chave AES-256 (64 caracteres hex) dos segredos 2FA; por omissão derivada do JWT_SECRET
  SECRETS_ENCRYPTION_KEY: Joi.string().hex().length(64).optional(),
});
