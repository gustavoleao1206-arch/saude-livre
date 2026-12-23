// ADR-0071 (T-0108): a fachada REAL dos boletos vinculados à nota contra um fetch simulado. Confere a rota, o método, a
// unidade, o cabeçalho anti-CSRF, a `Idempotency-Key` (só onde o OpenAPI exige) e que nenhum código, CNPJ ou nome de arquivo
// vai na URL.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { boletoFileProblem, createBoletosData, scanBoletoPages } from "@/features/finance/boletos-data";
import { getMockSession } from "@/mocks/session";
import { boletoLine } from "../../e2e/support/documents";

vi.unmock("@/features/finance/boletos-data");

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("admin");
const unitId = session.activeUnitId!;
const ID = "01890000-0000-7000-8000-000000000001";
const ID2 = "01890000-0000-7000-8000-000000000002";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LINE = boletoLine("2027-01-15", 124_053, 1);
const pdf = (name = "boletos.pdf") => new File(["%PDF-1.4 sintético"], name, { type: "application/pdf" });
const data = () => createBoletosData(session);
type Api = ReturnType<typeof data>;

interface Case {
  readonly name: keyof Api;
  readonly call: (a: Api) => Promise<unknown>;
  readonly method: string;
  readonly path: string;
  readonly query?: Record<string, string>;
  readonly idem?: true;
  readonly status?: number;
}
const reason = "Motivo sintético";
const versions = [{ titleId: ID, version: 1 }];
const CASES: readonly Case[] = [
  {
    name: "drafts",
    call: (a) => a.drafts(unitId),
    method: "GET",
    path: "finance/boleto-drafts",
    query: { unitId },
  },
  { name: "draft", call: (a) => a.draft(ID), method: "GET", path: `finance/boleto-drafts/${ID}` },
  {
    name: "create",
    call: (a) => a.create({ unitId, targetId: ID2 }),
    method: "POST",
    path: "finance/boleto-drafts",
    idem: true,
    status: 201,
  },
  {
    name: "update",
    call: (a) =>
      a.update(ID, { version: 1, targetId: null, rows: [{ id: ID2, source: "typed", code: LINE }], targets: [] }),
    method: "PUT",
    path: `finance/boleto-drafts/${ID}`,
  },
  {
    name: "addFile",
    call: (a) => a.addFile(ID, pdf()),
    method: "POST",
    path: `finance/boleto-drafts/${ID}/files`,
    idem: true,
  },
  {
    name: "removeFile",
    call: (a) => a.removeFile(ID, ID2, 3),
    method: "DELETE",
    path: `finance/boleto-drafts/${ID}/files/${ID2}`,
    query: { version: "3" },
  },
  {
    name: "file",
    call: (a) => a.file(ID, ID2),
    method: "GET",
    path: `finance/boleto-drafts/${ID}/files/${ID2}/file`,
  },
  {
    name: "discard",
    call: (a) => a.discard(ID, 2),
    method: "POST",
    path: `finance/boleto-drafts/${ID}/discard`,
    idem: true,
  },
  {
    name: "confirm",
    call: (a) => a.confirm(ID, { version: 2, planKey: "0".repeat(64), targetIds: [ID2] }),
    method: "POST",
    path: `finance/boleto-drafts/${ID}/confirm`,
    idem: true,
  },
  {
    name: "targets",
    call: (a) => a.targets({ unitId, search: "4521" }),
    method: "POST",
    path: "finance/boleto-targets",
  },
  { name: "obligation", call: (a) => a.obligation(ID), method: "GET", path: `finance/titles/${ID}/obligation` },
  {
    name: "schedule",
    call: (a) =>
      a.schedule(ID, {
        versions,
        parcels: [{ dueOn: "2027-01-15", amount: "100.00" }],
      }),
    method: "POST",
    path: `finance/titles/${ID}/schedule`,
    idem: true,
  },
  {
    name: "undo",
    call: (a) => a.undo(ID, { reason }),
    method: "POST",
    path: `finance/title-operations/${ID}/undo`,
    idem: true,
  },
  {
    name: "removeBoleto",
    call: (a) => a.removeBoleto(ID, { version: 1, reason }),
    method: "POST",
    path: `finance/boletos/${ID}/removal`,
    idem: true,
  },
  {
    name: "replaceBoleto",
    call: (a) => a.replaceBoleto(ID, { version: 1, reason, paymentCode: LINE, dueOn: "2027-01-15" }),
    method: "POST",
    path: `finance/boletos/${ID}/replacement`,
    idem: true,
  },
];

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());
const last = () => fetchMock.mock.calls.at(-1)![0] as Request;

describe("fachada dos boletos (API real)", () => {
  it("cobre todas as operações, e a Idempotency-Key vai exatamente onde o OpenAPI a exige", async () => {
    expect(CASES.map((c) => c.name).sort()).toEqual(Object.keys(data()).sort());
    const spec = (await import("../../../../packages/contracts/openapi/openapi.json")).default as {
      paths: Record<string, Record<string, { parameters?: { name: string; required?: boolean }[] }>>;
    };
    const template = (path: string) => path.replace(/\{[^}]+\}|[0-9a-f-]{36}/g, "{}");
    const required = new Map<string, boolean>();
    for (const [path, ops] of Object.entries(spec.paths))
      for (const [method, op] of Object.entries(ops))
        required.set(
          `${method.toUpperCase()} ${template(path)}`,
          !!op.parameters?.some((p) => p.name === "Idempotency-Key" && p.required),
        );
    for (const c of CASES)
      expect([c.name, required.get(`${c.method} ${template(`/api/v1/${c.path}`)}`)]).toEqual([c.name, !!c.idem]);
  });

  it.each(CASES)("$name: rota, método, unidade, CSRF e idempotência, sem dado do boleto na URL", async (c) => {
    fetchMock.mockImplementation(async () => Response.json({ inesperado: true }, { status: c.status ?? 200 }));
    if (c.name === "file") await c.call(data());
    else await expect(c.call(data())).rejects.toMatchObject({ problem: { code: "internal_error" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = last();
    const url = new URL(request.url);
    expect([request.method, url.pathname]).toEqual([c.method, `/api/v1/${c.path}`]);
    expect(Object.fromEntries(url.searchParams)).toEqual(c.query ?? {});
    expect(request.url).not.toContain(LINE);
    expect(request.headers.get(C.UNIT_HEADER)).toBe(unitId);
    expect(request.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    if (c.idem) expect(request.headers.get("idempotency-key")).toMatch(uuid);
    else expect(request.headers.get("idempotency-key")).toBeNull();
  });

  it("o arquivo vai como os próprios bytes, com o nome codificado no cabeçalho", async () => {
    fetchMock.mockImplementation(async () => Response.json({}, { status: 200 }));
    // Bytes que não são texto: um PDF comprimido ou com acentos chegaria estragado se passasse por texto no caminho.
    const bytes = Uint8Array.from({ length: 512 }, (_, i) => i % 256);
    await data()
      .addFile(ID, new File([bytes], "Boletos março.pdf", { type: "application/pdf" }))
      .catch(() => undefined);
    const request = last();
    expect(request.headers.get("idempotency-key")).toBeTruthy();
    expect(request.headers.get("content-type")).toBe("application/pdf");
    expect(decodeURIComponent(request.headers.get(C.FINANCE_TITLE_FILE_NAME_HEADER)!)).toBe("Boletos março.pdf");
    expect(new Uint8Array(await request.arrayBuffer())).toEqual(bytes);
  });

  it("arquivo de outro tipo, vazio ou grande demais é recusado antes da rede, com o nome dele", async () => {
    const text = new File(["x"], "lista.txt", { type: "text/plain" });
    const empty = new File([], "vazio.pdf", { type: "application/pdf" });
    const big = pdf("grande.pdf");
    Object.defineProperty(big, "size", { value: C.BOLETO_DRAFT_FILE_MAX_BYTES + 1 });
    expect(boletoFileProblem(text)).toMatch(/^lista\.txt: use o PDF/);
    expect(boletoFileProblem(empty)).toMatch(/^vazio\.pdf: o arquivo está vazio/);
    expect(boletoFileProblem(big)).toMatch(/^grande\.pdf: o PDF pode ter até 5 MB/);
    expect(boletoFileProblem(pdf())).toBeNull();
    for (const file of [text, empty, big])
      await expect(data().addFile(ID, file)).rejects.toMatchObject({
        problem: { code: "finance.attachment_invalid" },
      });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("id fora do formato e corpo inválido não chegam à rede", async () => {
    await expect(data().draft("../../admin")).rejects.toMatchObject({ problem: { code: "resource.not_found" } });
    await expect(data().obligation("x")).rejects.toMatchObject({ problem: { code: "resource.not_found" } });
    await expect(data().removeBoleto(ID, { version: 1, reason: "" })).rejects.toMatchObject({
      problem: { code: "validation_failed" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("um PDF sem foto nenhuma não inventa código", async () => {
    expect(await scanBoletoPages(pdf(), 1, "2026-12-23")).toEqual([]);
  });
});
