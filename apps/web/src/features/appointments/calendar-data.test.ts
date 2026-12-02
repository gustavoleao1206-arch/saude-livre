import type { AppointmentCalendar, SessionContext } from "@sl/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppointmentCalendarData, dayCount, monthGrid } from "./calendar-data";

const UNIT = "019a0000-0000-7000-8000-000000000001";
const session = { activeUnitId: UNIT } as unknown as SessionContext;
const calendar: AppointmentCalendar = {
  unitId: UNIT,
  timezone: "America/Maceio",
  days: [{ date: "2026-12-03", active: 4, byStatus: { scheduled: 3, confirmed: 1 } }],
};

describe("fachada do mês da agenda (M07)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lê as contagens do período com a unidade ativa (sem nomes)", async () => {
    const seen: Request[] = [];
    vi.stubGlobal("fetch", async (input: Request) => {
      seen.push(input.clone());
      return Response.json(calendar);
    });
    const res = await createAppointmentCalendarData(session).month({
      unitId: UNIT,
      from: "2026-11-29",
      to: "2027-01-02",
    });
    expect(res.days).toHaveLength(1);
    const url = new URL(seen[0]!.url);
    expect(url.pathname).toBe("/api/v1/appointments/calendar");
    expect(Object.fromEntries(url.searchParams)).toEqual({ unitId: UNIT, from: "2026-11-29", to: "2027-01-02" });
    expect(seen[0]!.headers.get("x-unit-id")).toBe(UNIT);
  });

  it("recusa antes da rede o período invertido ou acima de 42 dias", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const data = createAppointmentCalendarData(session);
    await expect(data.month({ unitId: UNIT, from: "2026-12-10", to: "2026-12-01" })).rejects.toThrow();
    await expect(data.month({ unitId: UNIT, from: "2026-12-01", to: "2027-01-31" })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a grade do mês tem semanas inteiras de domingo a sábado, dentro dos 42 dias", () => {
    const dez = monthGrid("2026-12");
    expect(dez.from).toBe("2026-11-29");
    expect(dez.to).toBe("2027-01-02");
    expect(dez.weeks).toHaveLength(5);
    expect(dez.weeks.every((w) => w.length === 7)).toBe(true);
    // Fevereiro de 2026 começa num domingo e termina num sábado: 4 semanas exatas.
    expect(monthGrid("2026-02")).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthGrid("2026-02").weeks).toHaveLength(4);
    // Agosto de 2026 pede 6 semanas (42 dias, o teto da API).
    expect(monthGrid("2026-08").weeks).toHaveLength(6);
    expect(() => monthGrid("2026-13")).toThrow();
  });

  it("o dia sem agendamento conta zero", () => {
    expect(dayCount(calendar, "2026-12-03").active).toBe(4);
    expect(dayCount(calendar, "2026-12-04")).toEqual({ date: "2026-12-04", active: 0, byStatus: {} });
    expect(dayCount(undefined, "2026-12-04").active).toBe(0);
  });
});
