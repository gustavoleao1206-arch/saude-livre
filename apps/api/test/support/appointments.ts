import { addDays, holidayOn, type HolidayPlace, instantOf, localDateTimeOf, SUNDAY, weekdayOf } from '@sl/contracts';
import type { FakeClock, TestBrowser } from './auth-app.js';
import { chave } from './patients.js';

/**
 * (M07c, ADR-0044) O primeiro dia em que a agenda abre a partir de `date`: domingo e feriado (nacional, do estado ou
 * da cidade da unidade) fecham em qualquer grade. Os testes que usam o relógio real agendam nele.
 */
export function diaAberto(date: string, place: HolidayPlace): string {
  let dia = date;
  while (weekdayOf(dia) === SUNDAY || holidayOn(dia, place) !== null) dia = addDays(dia, 1);
  return dia;
}

/** (M07a) Grade, uma exceção e um agendamento de uma rede, criados pela API (alvos do isolamento). */
export interface AgendaSemeada {
  /** Um horário livre da grade (daqui a 3 dias ou no dia aberto seguinte, 9h na unidade). */
  readonly horario: string;
  readonly agendamentoId: string;
  /** O link de assinatura .ics de quem semeou (M07, 0.31.0). */
  readonly linkId: string;
  readonly excecaoId: string;
}

async function ok<T>(promise: Promise<{ status: number; body: unknown }>, status: number, what: string): Promise<T> {
  const res = await promise;
  if (res.status !== status) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as T;
}

export async function semearAgenda(
  nav: TestBrowser,
  unitId: string,
  vacinaId: string,
  pacienteId: string,
  clock: FakeClock,
): Promise<AgendaSemeada> {
  const me = (await nav.get('/me')).body as { units: { id: string; timezone: string; uf: string; city: string }[] };
  const unit = me.units.find((u) => u.id === unitId)!;
  const tz = unit.timezone;
  const unidade = { headers: { 'X-Unit-Id': unitId } };
  await ok(
    nav.put(
      `/appointment-schedules/${unitId}`,
      {
        version: 0,
        slotMinutes: 30,
        capacityPerSlot: 5,
        minNoticeMinutes: 0,
        maxAdvanceDays: 90,
        hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '08:00', end: '18:00' })),
      },
      unidade,
    ),
    200,
    'grade',
  );
  const hoje = localDateTimeOf(clock.now(), tz).date;
  const excecao = await ok<{ id: string }>(
    nav.post(
      `/appointment-schedules/${unitId}/exceptions`,
      { date: addDays(hoje, 60), kind: 'closed', reason: 'Feriado do isolamento' },
      { headers: { ...chave().headers, 'X-Unit-Id': unitId } },
    ),
    201,
    'exceção',
  );
  const horario = instantOf(diaAberto(addDays(hoje, 3), unit), '09:00', tz).toISOString();
  const agendamento = await ok<{ id: string }>(
    nav.post(
      '/appointments',
      { unitId, patientId: pacienteId, startsAt: horario, items: [{ vaccineId: vacinaId }] },
      { headers: { ...chave().headers, 'X-Unit-Id': unitId } },
    ),
    201,
    'agendamento',
  );
  const link = await ok<{ feed: { id: string } }>(
    nav.post('/calendar-feeds', { unitId }, { headers: { ...chave().headers, 'X-Unit-Id': unitId } }),
    201,
    'link da agenda',
  );
  return { horario, agendamentoId: agendamento.id, excecaoId: excecao.id, linkId: link.feed.id };
}
