/**
 * Modelo HTML comum de todos os emails do StockMan (estilos inline, compatível com clientes
 * de email). Todo o texto é escapado: passe sempre texto simples, nunca HTML.
 */
export interface EmailContent {
  /** Título grande no topo */
  title: string;
  /** Texto de pré-visualização na caixa de entrada */
  preheader?: string;
  greeting?: string;
  paragraphs: string[];
  /** Pares rótulo/valor apresentados numa tabela (ex.: Documento, Ponto, Data) */
  details?: Array<[string, string]>;
  /** Botão azul principal */
  action?: { label: string; url: string };
  /** Aviso destacado (ex.: "Não partilhe este link") */
  warning?: string;
  /** Nota final em letra pequena */
  footer?: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderEmail(content: EmailContent): { html: string; text: string } {
  const e = escapeHtml;
  const paragraphs = content.paragraphs
    .map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:22px;color:#334155">${e(p)}</p>`)
    .join('');
  const details = content.details?.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:4px 0 18px;border-collapse:collapse">${content.details
        .map(
          ([label, value]) =>
            `<tr><td style="padding:6px 12px 6px 0;font-size:13px;color:#64748b;white-space:nowrap;vertical-align:top">${e(label)}</td><td style="padding:6px 0;font-size:14px;color:#0f172a">${e(value)}</td></tr>`,
        )
        .join('')}</table>`
    : '';
  const action = content.action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 22px"><tr><td style="border-radius:8px;background:#2563EB"><a href="${e(content.action.url)}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${e(content.action.label)}</a></td></tr></table><p style="margin:0 0 16px;font-size:12px;line-height:18px;color:#64748b">Se o botão não funcionar, copie este endereço para o browser:<br><span style="word-break:break-all;color:#2563EB">${e(content.action.url)}</span></p>`
    : '';
  const warning = content.warning
    ? `<p style="margin:0 0 16px;padding:10px 14px;border-radius:8px;background:#fef3c7;font-size:13px;line-height:20px;color:#92400e">${e(content.warning)}</p>`
    : '';
  const html = `<!DOCTYPE html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(content.title)}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<span style="display:none;max-height:0;overflow:hidden">${e(content.preheader ?? content.title)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e2e8f0">
<tr><td style="padding:20px 28px;border-bottom:1px solid #e2e8f0;font-size:18px;font-weight:700;color:#2563EB">StockMan</td></tr>
<tr><td style="padding:26px 28px 10px">
<h1 style="margin:0 0 16px;font-size:20px;line-height:28px;color:#0f172a">${e(content.title)}</h1>
${content.greeting ? `<p style="margin:0 0 14px;font-size:15px;color:#334155">${e(content.greeting)}</p>` : ''}
${paragraphs}${details}${warning}${action}
</td></tr>
<tr><td style="padding:16px 28px 22px;border-top:1px solid #e2e8f0;font-size:12px;line-height:18px;color:#94a3b8">${e(content.footer ?? 'Mensagem automática do StockMan. Não responda a este email.')}</td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    content.title,
    '',
    ...(content.greeting ? [content.greeting, ''] : []),
    ...content.paragraphs.flatMap((p) => [p, '']),
    ...(content.details ?? []).map(([label, value]) => `${label}: ${value}`),
    ...(content.details?.length ? [''] : []),
    ...(content.warning ? [content.warning, ''] : []),
    ...(content.action ? [`${content.action.label}: ${content.action.url}`, ''] : []),
    content.footer ?? 'Mensagem automática do StockMan. Não responda a este email.',
  ].join('\n');
  return { html, text };
}
