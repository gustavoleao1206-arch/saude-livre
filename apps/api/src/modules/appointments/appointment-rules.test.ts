import { describe, expect, it } from 'vitest';
import {
  bookable,
  contactPersonOf,
  daySchedule,
  followUpReasons,
  type MessageEventFacts,
  messageStateOf,
  noShowNeedsFollowUp,
  replyOf,
  reservationStateOf,
  STALE_ATTEMPT_MS,
} from './appointment-rules.js';

const T0 = new Date('2026-11-24T12:00:00Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const ev = (kind: string, minutes: number, extra: Partial<MessageEventFacts> = {}): MessageEventFacts => ({
  kind,
  attempt: null,
  errorCode: null,
  reply: null,
  provider: null,
  createdAt: at(minutes),
  ...extra,
});

describe('M07a: situação da mensagem pelos eventos (só inclusão)', () => {
  it('na fila → enviando → enviada → entregue → lida; a resposta fica à parte', () => {
    expect(messageStateOf([], T0, T0).status).toBe('queued');
    expect(messageStateOf([ev('attempt', 1)], T0, at(2)).status).toBe('sending');
    // Tentativa esquecida (a API caiu): volta para a fila.
    expect(messageStateOf([ev('attempt', 1)], T0, at(2 + STALE_ATTEMPT_MS / 60_000)).status).toBe('queued');
    const sent = [ev('attempt', 1), ev('sent', 2, { provider: 'simulated' })];
    expect(messageStateOf(sent, T0, at(3))).toMatchObject({ status: 'sent', attempts: 1, simulated: true });
    // A leitura vence a entrega mesmo fora de ordem.
    expect(messageStateOf([...sent, ev('read', 5), ev('delivered', 6)], T0, at(7)).status).toBe('read');
    expect(messageStateOf([...sent, ev('reply', 8, { reply: 'confirm' })], T0, at(9)).reply).toBe('confirm');
  });

  it('nova tentativa volta à fila; a falha vence tudo; o envio vence o "não enviada" gravado durante o envio', () => {
    const retry = [ev('attempt', 1), ev('retry', 2, { errorCode: 'provider_unreachable' })];
    expect(messageStateOf(retry, T0, at(3))).toMatchObject({ status: 'queued', errorCode: 'provider_unreachable' });
    expect(messageStateOf([...retry, ev('failed', 4, { errorCode: 'max_attempts' })], T0, at(5)).status).toBe('failed');
    expect(
      messageStateOf([ev('attempt', 1), ev('cancelled', 2, { errorCode: 'arrived' }), ev('sent', 3)], T0, at(4)).status,
    ).toBe('sent');
    expect(messageStateOf([ev('cancelled', 1, { errorCode: 'opted_out' })], T0, at(2))).toMatchObject({
      status: 'cancelled',
      errorCode: 'opted_out',
    });
    expect(messageStateOf([ev('sent', 1), ev('failed', 2, { errorCode: 'meta_131026' })], T0, at(3)).status).toBe(
      'failed',
    );
  });
});

describe('M07a: resposta pelo WhatsApp (o texto não é guardado)', () => {
  it('botões do modelo, "SAIR" digitado e outra coisa', () => {
    expect(replyOf({ buttonPayload: 'confirm' })).toBe('confirm');
    expect(replyOf({ buttonPayload: ' RESCHEDULE ' })).toBe('reschedule');
    expect(replyOf({ buttonPayload: 'opt_out' })).toBe('opt_out');
    expect(replyOf({ text: '  Sair ' })).toBe('opt_out');
    expect(replyOf({ text: 'PARAR' })).toBe('opt_out');
    expect(replyOf({ text: 'Posso ir às 10h?' })).toBe('other');
    expect(replyOf({ buttonPayload: 'qualquer' })).toBe('other');
  });
});

describe('M07a: quem atende e recebe (regra 1)', () => {
  const pessoa = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    fullName: `Pessoa ${id}`,
    socialName: null,
    status: 'active',
    phone1: '+5582988887777',
    phone1Whatsapp: true,
    phone2: null,
    phone2Whatsapp: false,
    ...extra,
  });
  it('o adulto atende; o menor, pelo primeiro responsável legal efetivo', () => {
    expect(contactPersonOf(pessoa('a'), false, [])).toMatchObject({ relation: 'self', person: { id: 'a' } });
    const links = [
      { guardianId: 'avo', relationship: 'grandparent', isLegal: false, createdAt: at(1), guardian: pessoa('avo') },
      { guardianId: 'pai', relationship: 'father', isLegal: true, createdAt: at(3), guardian: pessoa('pai') },
      { guardianId: 'mae', relationship: 'mother', isLegal: true, createdAt: at(2), guardian: pessoa('mae') },
    ];
    expect(contactPersonOf(pessoa('c'), true, links)).toMatchObject({ relation: 'guardian', person: { id: 'mae' } });
    expect(contactPersonOf(pessoa('c'), true, [links[0]!])).toBeNull();
  });
});

describe('M07a: grade, antecedência e reserva', () => {
  const settings = { slotMinutes: 30, hours: [{ weekday: 2, start: '08:00', end: '09:00' }] };
  const place = { uf: 'AL', city: 'Maceió' };
  it('dia sem atendimento, fechado, com horários, no domingo e no feriado (M07c)', () => {
    expect(daySchedule(settings, '2026-11-25', null, place).closedReason).toBe('closed_weekday');
    expect(daySchedule(settings, '2026-11-24', { kind: 'closed', start: null, end: null }, place).closedReason).toBe(
      'exception',
    );
    expect(daySchedule(settings, '2026-11-24', null, place)).toEqual({
      times: ['08:00', '08:30'],
      closedReason: null,
      holiday: null,
    });
    expect(daySchedule(settings, '2026-11-29', null, place).closedReason).toBe('sunday');
    // 8 de dezembro de 2026 é terça e feriado municipal em Maceió.
    const tuesday = { slotMinutes: 30, hours: [{ weekday: 2, start: '08:00', end: '09:00' }] };
    expect(daySchedule(tuesday, '2026-12-08', null, place)).toMatchObject({ times: [], closedReason: 'holiday' });
    expect(daySchedule(tuesday, '2026-12-08', null, { uf: 'PE', city: 'Recife' }).times).toHaveLength(2);
  });
  it('no passado, antes da antecedência mínima ou depois da máxima não se agenda', () => {
    const s = { minNoticeMinutes: 60, maxAdvanceDays: 30 };
    expect(bookable(at(-1), '2026-11-24', '2026-11-24', T0, s)).toBe(false);
    expect(bookable(at(30), '2026-11-24', '2026-11-24', T0, s)).toBe(false);
    expect(bookable(at(90), '2026-11-24', '2026-11-24', T0, s)).toBe(true);
    expect(bookable(at(60 * 24 * 31), '2026-12-25', '2026-11-24', T0, s)).toBe(false);
  });
  it('reserva: reservada, a 7 dias, sem estoque', () => {
    expect(reservationStateOf(true, '2026-12-30', '2026-11-24')).toBe('reserved');
    expect(reservationStateOf(false, '2026-12-30', '2026-11-24')).toBe('waiting');
    expect(reservationStateOf(false, '2026-11-30', '2026-11-24')).toBe('no_stock');
  });
});

describe('M07a: lista de pendências da recepção (regra 9)', () => {
  const base = {
    status: 'scheduled' as const,
    date: '2026-11-25',
    today: '2026-11-24',
    rescheduleRequested: false,
    confirmation: null,
    contactHasWhatsapp: true,
    optedOut: false,
    openWithoutReservation: 0,
    insideSchedule: true,
    messaging: 'simulated' as const,
  };
  const state = (status: string, extra: Record<string, unknown> = {}) =>
    ({ status, attempts: 1, errorCode: null, reply: null, simulated: true, updatedAt: T0, ...extra }) as never;
  it('A1: com o canal desligado, hoje e amanhã ainda não confirmados viram "confirmar por telefone"', () => {
    const off = { ...base, messaging: 'disabled' as const };
    // Amanhã e hoje, sem mensagem ou com ela parada na fila.
    expect(followUpReasons(off)).toEqual(['confirm_by_phone']);
    expect(followUpReasons({ ...off, date: '2026-11-24' })).toEqual(['confirm_by_phone']);
    expect(followUpReasons({ ...off, confirmation: state('queued') })).toEqual(['confirm_by_phone']);
    expect(followUpReasons({ ...off, confirmation: state('sending') })).toEqual(['confirm_by_phone']);
    // Sem WhatsApp ou com oposição: também por telefone, no lugar do "sem WhatsApp".
    expect(followUpReasons({ ...off, contactHasWhatsapp: false })).toEqual(['confirm_by_phone']);
    expect(followUpReasons({ ...off, optedOut: true, confirmation: state('queued') })).toEqual(['confirm_by_phone']);
    // Depois de amanhã: ainda não.
    expect(followUpReasons({ ...off, date: '2026-11-26' })).toEqual([]);
    expect(followUpReasons({ ...off, date: '2026-11-26', contactHasWhatsapp: false })).toEqual([]);
    // Confirmado (pelo telefone ou antes): sai; os outros motivos continuam.
    expect(followUpReasons({ ...off, status: 'confirmed' })).toEqual([]);
    expect(followUpReasons({ ...off, status: 'confirmed', openWithoutReservation: 1 })).toEqual(['no_stock']);
    // Junto com os outros motivos, na ordem do contrato.
    expect(followUpReasons({ ...off, rescheduleRequested: true, insideSchedule: false })).toEqual([
      'reschedule_requested',
      'confirm_by_phone',
      'outside_schedule',
    ]);
    // Uma mensagem que já saiu antes de o canal ser desligado segue as regras de sempre.
    expect(followUpReasons({ ...off, confirmation: state('sent') })).toEqual(['no_reply']);
    expect(followUpReasons({ ...off, confirmation: state('failed') })).toEqual(['message_failed']);
    expect(followUpReasons({ ...off, confirmation: state('cancelled', { errorCode: 'no_whatsapp' }) })).toEqual([
      'no_whatsapp',
    ]);
  });
  it('A1: com o canal simulado ou oficial, nada muda', () => {
    for (const messaging of ['simulated', 'meta'] as const) {
      const on = { ...base, messaging };
      expect(followUpReasons(on)).toEqual([]);
      expect(followUpReasons({ ...on, confirmation: state('queued') })).toEqual([]);
      expect(followUpReasons({ ...on, contactHasWhatsapp: false })).toEqual(['no_whatsapp']);
      expect(followUpReasons({ ...on, confirmation: state('sent') })).toEqual(['no_reply']);
    }
  });
  it('cada motivo', () => {
    expect(followUpReasons(base)).toEqual([]);
    expect(followUpReasons({ ...base, rescheduleRequested: true })).toEqual(['reschedule_requested']);
    expect(followUpReasons({ ...base, confirmation: state('sent') })).toEqual(['no_reply']);
    expect(followUpReasons({ ...base, confirmation: state('sent', { reply: 'other' }) })).toEqual([
      'unrecognized_reply',
    ]);
    expect(followUpReasons({ ...base, confirmation: state('failed') })).toEqual(['message_failed']);
    expect(followUpReasons({ ...base, confirmation: state('cancelled', { errorCode: 'opted_out' }) })).toEqual([
      'no_whatsapp',
    ]);
    // Sem mensagem ainda, a véspera sem WhatsApp já aparece.
    expect(followUpReasons({ ...base, contactHasWhatsapp: false })).toEqual(['no_whatsapp']);
    expect(followUpReasons({ ...base, date: '2026-11-28', contactHasWhatsapp: false })).toEqual([]);
    expect(followUpReasons({ ...base, openWithoutReservation: 1 })).toEqual(['no_stock']);
    expect(followUpReasons({ ...base, insideSchedule: false })).toEqual(['outside_schedule']);
    // Confirmado: a confirmação não é mais pendência; o resto continua.
    expect(
      followUpReasons({ ...base, status: 'confirmed', confirmation: state('sent'), openWithoutReservation: 2 }),
    ).toEqual(['no_stock']);
    expect(followUpReasons({ ...base, status: 'arrived', rescheduleRequested: true })).toEqual([]);
  });
});

describe('A5 (0.46.0): a falta na lista de pendências', () => {
  it('entra do dia seguinte até 7 dias depois, enquanto não for resolvida', () => {
    const falta = (today: string, resolved = false) => noShowNeedsFollowUp({ date: '2026-12-01', today, resolved });
    expect(falta('2026-12-01')).toBe(false); // a falta de hoje só aparece amanhã
    expect(falta('2026-12-02')).toBe(true);
    expect(falta('2026-12-08')).toBe(true);
    expect(falta('2026-12-09')).toBe(false); // passou dos 7 dias
    expect(falta('2026-12-03', true)).toBe(false); // outro horário ou contato que encerra
  });
});
