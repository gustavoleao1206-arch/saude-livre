import { createHmac, timingSafeEqual } from 'node:crypto';
import { type MessagingMode, type OutboundMessageTemplate, WHATSAPP_TEMPLATES } from '@sl/contracts';

export const MESSAGING_PROVIDER = Symbol('MESSAGING_PROVIDER');

/** O que o emissor recebe: o número (E.164), o modelo e os quatro parâmetros. Nada além disso sai da API. */
export interface OutboundSend {
  readonly messageId: string;
  /** E.164 (+5582987654321). */
  readonly to: string;
  readonly template: OutboundMessageTemplate;
  /** Primeiro nome, unidade, data (dd/mm/aaaa) e hora (HH:MM). */
  readonly parameters: readonly [string, string, string, string];
}

export type SendResult =
  | { readonly ok: true; readonly providerMessageId: string }
  | { readonly ok: false; readonly retryable: boolean; readonly code: string };

/** Emissor por adaptador (ADR-0019), como o emissor fiscal (ADR-0015) e a consulta de CPF (ADR-0012). */
export interface MessagingProvider {
  readonly mode: MessagingMode;
  send(input: OutboundSend): Promise<SendResult>;
  /** Só no modo real: confere a assinatura do webhook (`X-Hub-Signature-256`) sobre o corpo cru. */
  verifySignature(rawBody: Buffer, header: string | undefined): boolean;
  /** Só no modo real: o token da verificação da inscrição do webhook (GET). */
  verifyToken(token: string | undefined): boolean;
}

/** Final do número que o simulado recusa, para testar a falha (como o código 999999 do fiscal). */
export const SIMULATED_REJECTED_SUFFIX = '0000';

/**
 * Simulado (fora de produção): "envia" na hora, com o id `sim-<mensagem>`, sem sair nada da máquina. Recusa os
 * números que terminam em 0000 (falha definitiva). Sem webhook: as respostas, nos testes, entram pelo mesmo
 * serviço do webhook.
 */
export class SimulatedMessagingProvider implements MessagingProvider {
  readonly mode = 'simulated' as const;

  send(input: OutboundSend): Promise<SendResult> {
    if (input.to.endsWith(SIMULATED_REJECTED_SUFFIX)) {
      return Promise.resolve({ ok: false, retryable: false, code: 'simulated_invalid_number' });
    }
    return Promise.resolve({ ok: true, providerMessageId: `sim-${input.messageId}` });
  }

  verifySignature(): boolean {
    return false;
  }

  verifyToken(): boolean {
    return false;
  }
}

/** Desligado (padrão em produção até a contratação): a fila não é processada e o webhook não existe. */
export class DisabledMessagingProvider implements MessagingProvider {
  readonly mode = 'disabled' as const;

  send(): Promise<SendResult> {
    return Promise.resolve({ ok: false, retryable: true, code: 'provider_disabled' });
  }

  verifySignature(): boolean {
    return false;
  }

  verifyToken(): boolean {
    return false;
  }
}

export interface MetaConfig {
  /** Ex.: https://graph.facebook.com/v23.0 (nos testes, um servidor local). */
  readonly apiUrl: string;
  readonly phoneNumberId: string;
  readonly accessToken: string;
  readonly appSecret: string;
  readonly verifyToken: string;
}

const safeEqual = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * WhatsApp oficial (API de nuvem da Meta). Só com a contratação aprovada pelo proprietário: os valores vêm do
 * ambiente do servidor, nunca do repositório. Envia modelos de "utilidade" com os quatro parâmetros e os botões de
 * resposta rápida com o código da resposta (`confirm`, `reschedule`, `opt_out`).
 */
export class MetaMessagingProvider implements MessagingProvider {
  readonly mode = 'meta' as const;

  constructor(
    private readonly config: MetaConfig,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(input: OutboundSend): Promise<SendResult> {
    const template = WHATSAPP_TEMPLATES[input.template];
    const body = {
      messaging_product: 'whatsapp',
      to: input.to.replace(/^\+/, ''),
      type: 'template',
      template: {
        name: template.name,
        language: { code: 'pt_BR' },
        components: [
          { type: 'body', parameters: input.parameters.map((text) => ({ type: 'text', text })) },
          ...template.buttons.map((b, index) => ({
            type: 'button',
            sub_type: 'quick_reply',
            index: String(index),
            parameters: [{ type: 'payload', payload: b.reply }],
          })),
        ],
      },
    };
    let res: Response;
    try {
      res = await this.fetcher(`${this.config.apiUrl}/${this.config.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return { ok: false, retryable: true, code: 'provider_unreachable' };
    }
    const json = (await res.json().catch(() => null)) as {
      messages?: { id?: string }[];
      error?: { code?: number };
    } | null;
    const id = json?.messages?.[0]?.id;
    if (res.ok && typeof id === 'string' && id.length > 0 && id.length <= 200) {
      return { ok: true, providerMessageId: id };
    }
    const code = `meta_${String(json?.error?.code ?? res.status)}`.slice(0, 40);
    // Limite de envio e falhas do lado da Meta: tenta de novo; o resto (número inválido, modelo) é definitivo.
    return { ok: false, retryable: res.status === 429 || res.status >= 500, code };
  }

  verifySignature(rawBody: Buffer, header: string | undefined): boolean {
    if (!header?.startsWith('sha256=')) return false;
    const expected = createHmac('sha256', this.config.appSecret).update(rawBody).digest('hex');
    return safeEqual(header.slice('sha256='.length), expected);
  }

  verifyToken(token: string | undefined): boolean {
    return typeof token === 'string' && safeEqual(token, this.config.verifyToken);
  }
}
