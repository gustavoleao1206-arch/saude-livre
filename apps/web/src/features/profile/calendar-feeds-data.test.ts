import type { CalendarFeed, SessionContext } from "@sl/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CALENDAR_FEED_STATE_LABELS, createCalendarFeedsData, feedState } from "./calendar-feeds-data";

const UNIT = "019a0000-0000-7000-8000-000000000001";
const ID = "019a0000-0000-7000-8000-000000000009";
const session = { activeUnitId: UNIT } as unknown as SessionContext;
const feed: CalendarFeed = {
  id: ID,
  unitId: UNIT,
  unitName: "Unidade Fictícia",
  createdAt: "2026-12-01T12:00:00.000Z",
  expiresAt: "2027-03-01T12:00:00.000Z",
  revokedAt: null,
  lastFetchedAt: null,
  fetchCount: 0,
};
const created = { feed, url: `https://ccasaude.test/api/v1/calendar-feeds/${"a".repeat(43)}.ics` };

describe("fachada dos links da agenda (.ics, M07)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const capture = () => {
    const seen: Request[] = [];
    vi.stubGlobal("fetch", async (input: Request) => {
      seen.push(input.clone());
      const path = new URL(input.url).pathname;
      if (path.endsWith("/revoke")) return Response.json({ ...feed, revokedAt: "2026-12-02T12:00:00.000Z" });
      if (input.method === "POST") return Response.json(created, { status: 201 });
      if (path.endsWith("/network"))
        return Response.json({ items: [{ ...feed, user: { id: ID, name: "Pessoa Fictícia" } }] });
      return Response.json({ items: [feed] });
    });
    return seen;
  };

  it("gera, renova e revoga com Idempotency-Key (a dada, para repetir o pedido, ou uma nova) e a unidade ativa", async () => {
    const seen = capture();
    const data = createCalendarFeedsData(session);
    const novo = await data.create(UNIT, "chave-de-teste-123");
    expect(novo.url).toMatch(/\.ics$/);
    await data.renew(ID);
    await data.revoke(ID);
    expect(seen.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      "POST /api/v1/calendar-feeds",
      `POST /api/v1/calendar-feeds/${ID}/renew`,
      `POST /api/v1/calendar-feeds/${ID}/revoke`,
    ]);
    expect(seen[0]!.headers.get("idempotency-key")).toBe("chave-de-teste-123");
    expect(seen[1]!.headers.get("idempotency-key")).toMatch(/.{8,}/);
    expect(seen[1]!.headers.get("idempotency-key")).not.toBe(seen[2]!.headers.get("idempotency-key"));
    for (const r of seen) expect(r.headers.get("x-unit-id")).toBe(UNIT);
    expect(await seen[0]!.json()).toEqual({ unitId: UNIT });
  });

  it("lista os próprios links e, para o administrador, os da rede, e revoga o de outra pessoa", async () => {
    const seen = capture();
    const data = createCalendarFeedsData(session);
    expect((await data.list()).items).toHaveLength(1);
    expect((await data.networkList()).items[0]!.user.name).toBe("Pessoa Fictícia");
    await data.networkRevoke(ID);
    expect(seen.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      "GET /api/v1/calendar-feeds",
      "GET /api/v1/calendar-feeds/network",
      `POST /api/v1/calendar-feeds/network/${ID}/revoke`,
    ]);
  });

  it("id fora do formato vira 'não encontrado' sem chamar a API", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(createCalendarFeedsData(session).revoke("nao-e-uuid")).rejects.toMatchObject({
      problem: { code: "resource.not_found" },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("situação do link: em vigor, vencendo (menos de 14 dias), vencido e revogado", () => {
    expect(feedState(feed, new Date("2027-01-01T12:00:00Z"))).toBe("active");
    expect(feedState(feed, new Date("2027-02-20T12:00:00Z"))).toBe("expiring");
    expect(feedState(feed, new Date("2027-03-02T12:00:00Z"))).toBe("expired");
    expect(feedState({ ...feed, revokedAt: "2026-12-02T12:00:00.000Z" }, new Date("2027-01-01T12:00:00Z"))).toBe(
      "revoked",
    );
    expect(CALENDAR_FEED_STATE_LABELS.expiring).toBe("Vence em breve");
  });
});
