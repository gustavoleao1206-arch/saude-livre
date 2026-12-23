import { randomUUID } from 'node:crypto';
import { addDays, holidayOn, instantOf, localDateTimeOf, nfeAccessKeyCheckDigit } from '@sl/contracts';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectStatus, FakeClock, type TestBrowser } from '../support/auth-app.js';
import { inTenant } from '../support/auth-fixtures.js';
import type { Suprimentos } from '../support/supplies.js';

/** Dias à frente sem feriado (nacional, de Alagoas ou de Maceió) que os testes da agenda usam a partir de hoje. */
const DIAS_SEM_FERIADO = 45;

/**
 * Uma segunda-feira às 12h UTC (9h em Maceió), a partir de amanhã: sempre no futuro do relógio real, numa hora dentro
 * da janela de envio. Desde o M07c (ADR-0044) domingo e feriado fecham a agenda em qualquer grade; por isso a semana
 * começa na segunda e os 45 dias seguintes não têm feriado (os testes agendam até 40 dias à frente).
 */
export function relogioDaAgenda(): FakeClock {
  const n = new Date();
  let dia = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1, 12, 0, 0));
  const maceio = { uf: 'AL', city: 'Maceió' };
  for (;;) {
    const iso = dia.toISOString().slice(0, 10);
    const livre = Array.from({ length: DIAS_SEM_FERIADO }, (_, i) => addDays(iso, i)).every(
      (d) => holidayOn(d, maceio) === null,
    );
    if (dia.getUTCDay() === 1 && livre) return new FakeClock(dia);
    dia = new Date(dia.getTime() + 24 * 60 * 60 * 1000);
  }
}

export const naUnidade = (unitId: string) => ({ headers: { 'Idempotency-Key': randomUUID(), 'X-Unit-Id': unitId } });
export const soUnidade = (unitId: string) => ({ headers: { 'X-Unit-Id': unitId } });

/** Todos os dias das 8h às 18h, de 30 em 30 minutos, 2 vagas por horário (o domingo fecha mesmo assim, M07c). */
export const GRADE = {
  version: 0,
  slotMinutes: 30,
  capacityPerSlot: 2,
  minNoticeMinutes: 0,
  maxAdvanceDays: 60,
  hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '08:00', end: '18:00' })),
};

export interface Agenda {
  readonly tz: string;
  /** O dia de hoje na unidade, pelo relógio do teste. */
  hoje(): string;
  /** O instante (ISO) do dia `hoje + dias` à hora `hora` na unidade. */
  horario(dias: number, hora: string): string;
}

export function agendaDe(clock: FakeClock, tz: string): Agenda {
  return {
    tz,
    hoje: () => localDateTimeOf(clock.now(), tz).date,
    horario: (dias, hora) => instantOf(addDays(localDateTimeOf(clock.now(), tz).date, dias), hora, tz).toISOString(),
  };
}

/** Venda confirmada (sem pagamento) de `quantidade` doses da vacina para a pessoa; devolve os direitos. */
export async function venderDoses(
  nav: TestBrowser,
  unitId: string,
  input: { vacinaId: string; beneficiarioId: string; pagadorId: string; quantidade?: number; intent?: string },
): Promise<{ vendaId: string; versao: number; direitos: string[] }> {
  const rascunho = await nav.post(
    '/sales',
    {
      unitId,
      payerPersonId: input.pagadorId,
      items: [
        {
          itemKind: 'vaccine',
          itemId: input.vacinaId,
          beneficiaryPersonId: input.beneficiarioId,
          quantity: input.quantidade ?? 1,
          intent: input.intent ?? 'scheduled',
        },
      ],
    },
    naUnidade(unitId),
  );
  expectStatus(rascunho, 201);
  const { id, version } = rascunho.body as { id: string; version: number };
  const confirmada = await nav.post(`/sales/${id}/confirm`, { version }, naUnidade(unitId));
  expectStatus(confirmada, 200);
  const direitos = await nav.get(`/dose-entitlements?unitId=${unitId}&saleId=${id}`, soUnidade(unitId));
  expectStatus(direitos, 200);
  return {
    vendaId: id,
    versao: (confirmada.body as { version: number }).version,
    direitos: (direitos.body as { items: { id: string; doseIndex: number }[] }).items
      .sort((a, b) => a.doseIndex - b.doseIndex)
      .map((d) => d.id),
  };
}

let nota = 700;
/** Recebimento de um lote novo pela API (dispara a reserva das doses agendadas sem reserva). */
export async function receberLote(
  nav: TestBrowser,
  sup: Suprimentos,
  unitId: string,
  input: { lote: string; validade: string; doses: number; hoje: string; apresentacaoId?: string; valor?: string },
): Promise<string> {
  nota += 1;
  const me = (await nav.get('/me')).body as { units: { id: string; legalEntityCnpj: string }[] };
  const recipient = me.units.find((u) => u.id === unitId)!.legalEntityCnpj;
  const valor = input.valor ?? `${String(input.doses)}.00`;
  const first43 = `272611${sup.fornecedorCnpj}55001${String(nota).padStart(9, '0')}112345678`;
  const res = await nav.post(
    '/stock/receipts',
    {
      unitId,
      supplierId: sup.fornecedorId,
      invoice: {
        accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
        number: nota,
        series: 1,
        issuedOn: addDays(input.hoje, -1),
        issuerCnpj: sup.fornecedorCnpj,
        recipientCnpj: recipient,
        total: valor,
      },
      arrivalTemperatureC: 5,
      withoutOrderReason: 'Lote da agenda',
      items: [
        {
          productId: input.apresentacaoId ?? sup.apresentacaoId,
          commercialUnit: 'dose',
          quantity: input.doses,
          costs: { product: valor },
          lots: [{ lotNumber: input.lote, expiresOn: input.validade, doses: input.doses }],
        },
      ],
    },
    { headers: { 'Idempotency-Key': randomUUID() } },
  );
  expectStatus(res, 201);
  return (res.body as { items: { lots: { lot: { id: string } }[] }[] }).items[0]!.lots[0]!.lot.id;
}

export const saldoDe = (owner: PrismaClient, tenantId: string, unitId: string, lotId: string) =>
  inTenant(owner, tenantId, (tx) =>
    tx.stockBalance.findUniqueOrThrow({ where: { tenantId_unitId_lotId: { tenantId, unitId, lotId } } }),
  );

export const direitoDe = (owner: PrismaClient, tenantId: string, id: string) =>
  inTenant(owner, tenantId, (tx) => tx.doseEntitlement.findUniqueOrThrow({ where: { id } }));

/** O reservado de cada saldo é a soma das reservas abertas (deve ser zero divergência). */
export const divergencias = async (owner: PrismaClient, tenantId: string): Promise<number> =>
  (
    await inTenant(
      owner,
      tenantId,
      (tx) => tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM appointment_reservation_divergences()`,
    )
  )[0]!.n +
  (
    await inTenant(
      owner,
      tenantId,
      (tx) => tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM stock_ledger_divergences()`,
    )
  )[0]!.n;

/** Corpo do webhook da API de nuvem do WhatsApp com uma resposta. */
export function respostaWhatsapp(input: {
  id?: string;
  from: string;
  context?: string;
  button?: string;
  text?: string;
}): object {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'conta',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: '1234567890' },
              messages: [
                {
                  id: input.id ?? `wamid.RESP${randomUUID().replaceAll('-', '').slice(0, 12)}`,
                  from: input.from,
                  timestamp: '1764000000',
                  type: input.button ? 'button' : 'text',
                  ...(input.context ? { context: { id: input.context } } : {}),
                  ...(input.button ? { button: { payload: input.button, text: 'Botão' } } : {}),
                  ...(input.text ? { text: { body: input.text } } : {}),
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

export function statusWhatsapp(id: string, status: string): object {
  return {
    object: 'whatsapp_business_account',
    entry: [
      { id: 'conta', changes: [{ field: 'messages', value: { statuses: [{ id, status, timestamp: '1764000000' }] } }] },
    ],
  };
}
