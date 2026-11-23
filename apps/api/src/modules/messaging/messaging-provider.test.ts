import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type MessagingProvider, MetaMessagingProvider, SimulatedMessagingProvider } from './messaging-provider.js';

const config = {
  apiUrl: 'https://graph.example.test/v23.0',
  phoneNumberId: '1234567890',
  accessToken: 'token-ficticio',
  appSecret: 'segredo-ficticio-do-app',
  verifyToken: 'verificacao-ficticia-1',
};
const send = {
  messageId: '01960000-0000-7000-8000-000000000001',
  to: '+5582988776655',
  template: 'appointment_confirmation' as const,
  parameters: ['Joana', 'Maceió Centro', '25/11/2026', '09:30'] as const,
};

describe('ADR-0019: emissor do WhatsApp', () => {
  it('simulado: nada sai; recusa os números que terminam em 0000', async () => {
    const p: MessagingProvider = new SimulatedMessagingProvider();
    expect(await p.send(send)).toEqual({ ok: true, providerMessageId: `sim-${send.messageId}` });
    expect(await p.send({ ...send, to: '+5582900000000' })).toMatchObject({ ok: false, retryable: false });
    expect(p.verifySignature(Buffer.from('{}'), 'sha256=x')).toBe(false);
  });

  it('oficial: manda o modelo com os quatro parâmetros e os botões; classifica as falhas', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const reply = (status: number, body: unknown) =>
      ((url: string, init: RequestInit) => {
        calls.push({ url, init });
        return Promise.resolve(new Response(JSON.stringify(body), { status }));
      }) as unknown as typeof fetch;
    const ok = await new MetaMessagingProvider(config, reply(200, { messages: [{ id: 'wamid.ABC' }] })).send(send);
    expect(ok).toEqual({ ok: true, providerMessageId: 'wamid.ABC' });
    expect(calls[0]!.url).toBe('https://graph.example.test/v23.0/1234567890/messages');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer token-ficticio');
    const body = JSON.parse(calls[0]!.init.body as string) as {
      to: string;
      template: { name: string; components: { type: string; parameters: { text?: string; payload?: string }[] }[] };
    };
    expect(body.to).toBe('5582988776655');
    expect(body.template.name).toBe('sl_confirmacao_agendamento');
    expect(body.template.components[0]!.parameters.map((p) => p.text)).toEqual([...send.parameters]);
    expect(body.template.components.slice(1).map((c) => c.parameters[0]!.payload)).toEqual([
      'confirm',
      'reschedule',
      'opt_out',
    ]);
    expect(await new MetaMessagingProvider(config, reply(429, { error: { code: 130429 } })).send(send)).toEqual({
      ok: false,
      retryable: true,
      code: 'meta_130429',
    });
    expect(await new MetaMessagingProvider(config, reply(400, { error: { code: 131026 } })).send(send)).toEqual({
      ok: false,
      retryable: false,
      code: 'meta_131026',
    });
    const offline = (() => Promise.reject(new Error('rede'))) as unknown as typeof fetch;
    expect(await new MetaMessagingProvider(config, offline).send(send)).toMatchObject({ ok: false, retryable: true });
  });

  it('oficial: assinatura do webhook (HMAC-SHA256 do corpo cru) e token da inscrição', () => {
    const p = new MetaMessagingProvider(config);
    const raw = Buffer.from('{"entry":[]}');
    const sig = `sha256=${createHmac('sha256', config.appSecret).update(raw).digest('hex')}`;
    expect(p.verifySignature(raw, sig)).toBe(true);
    expect(p.verifySignature(Buffer.from('{"entry":[1]}'), sig)).toBe(false);
    expect(p.verifySignature(raw, undefined)).toBe(false);
    expect(p.verifySignature(raw, 'sha1=abc')).toBe(false);
    expect(p.verifyToken('verificacao-ficticia-1')).toBe(true);
    expect(p.verifyToken('outra')).toBe(false);
  });
});
