// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M07, calendário; `.ai/architecture/M07-calendario-externo.md`). O Codex pode
// IMPORTAR, não editar.
//
// Fachada do MÊS DA AGENDA (`appointments.read` na unidade): para cada dia, quantos horários há por situação, SEM
// NOMES — serve à visão de mês em Agendamentos e ao mês do Dashboard, que fica aberto à vista de quem passa. A semana
// e o dia, com os nomes, vêm da lista de sempre (`createAppointmentsData(session).list({ unitId, from, to })`, até 31
// dias).
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros como `ProblemError`) e o
// `X-Unit-Id` da unidade ativa. Nos testes de componente, troque esta fachada no próprio arquivo:
// `vi.mock("@/features/appointments/calendar-data", …)`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { queryOf, unitHeaders } from "@/lib/api/params";
import { parseData } from "@/lib/api/response";

export interface AppointmentCalendarData {
  /** `GET /appointments/calendar?unitId&from&to`: até 42 dias (a grade de 6 semanas de um mês), só contagens. */
  month(query: C.AppointmentCalendarQuery): Promise<C.AppointmentCalendar>;
}

export function createAppointmentCalendarData(session: C.SessionContext): AppointmentCalendarData {
  const header = unitHeaders(session);
  return {
    month: async (query) =>
      parseData(
        C.AppointmentCalendarSchema,
        await browserApi.GET("/api/v1/appointments/calendar", {
          params: { query: queryOf(C.AppointmentCalendarQuerySchema, query), header },
        }),
      ),
  };
}

const iso = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * A grade do mês (`yyyy-mm`) em semanas de domingo a sábado: de quantos dias antes do dia 1 até quantos depois do último,
 * sempre inteira (até 6 semanas, dentro dos 42 dias da API). Datas de calendário, sem fuso.
 */
export function monthGrid(month: string): { from: string; to: string; weeks: string[][] } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`Mês inválido: ${month}`);
  const [y, m] = month.split("-").map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  const last = new Date(Date.UTC(y, m, 0));
  const start = new Date(first.getTime() - first.getUTCDay() * 86_400_000);
  const end = new Date(last.getTime() + (6 - last.getUTCDay()) * 86_400_000);
  const weeks: string[][] = [];
  for (let d = start; d <= end; d = new Date(d.getTime() + 7 * 86_400_000)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => iso(new Date(d.getTime() + i * 86_400_000))));
  }
  return { from: iso(start), to: iso(end), weeks };
}

/** A contagem de um dia na resposta (os dias sem agendamento não vêm: zero). */
export function dayCount(calendar: C.AppointmentCalendar | undefined, date: string): C.AppointmentCalendarDay {
  return calendar?.days.find((d) => d.date === date) ?? { date, active: 0, byStatus: {} };
}
