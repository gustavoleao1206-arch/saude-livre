// Camada de dados REAL de pacientes (features/patients/data) contra um fetch simulado: rota, método,
// corpo, CSRF em toda requisição, X-Unit-Id, Idempotency-Key, termo da busca só no corpo, ids fora do
// formato UUID e validação da resposta.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createPatientsData } from "@/features/patients/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { createPatientsMock } from "@/mocks/patients/data";
import { patientMockControls } from "@/mocks/patients/store";
import { getMockSession } from "@/mocks/session";

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("recepcao");
const api = () => createPatientsData(session);
const requests = () => fetchMock.mock.calls.map(([input]) => input as Request);
const last = () => requests().at(-1)!;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ID = "01890000-0000-7000-8000-000000000001";
const LINK = "01890000-0000-7000-8000-000000000002";
let sample: { patient: C.Patient; item: C.PatientListItem };

beforeEach(async () => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  patientMockControls.latencyMs = 0;
  // Respostas de verdade do mock (formato do contrato) para o fetch simulado devolver.
  const mock = createPatientsMock({ ...session, tenant: { ...session.tenant, id: crypto.randomUUID() } });
  const found = await mock.search({ query: "Família" });
  const patient = await mock.get(found.items[0]!.id);
  sample = { patient, item: found.items[0]! };
});
afterEach(() => vi.unstubAllGlobals());

describe("fachada de pacientes (API real)", () => {
  it("busca: POST com o termo só no corpo, unidade da sessão e CSRF; resposta validada pelo contrato", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ items: [sample.item], truncated: false }));
    await expect(api().search({ query: "  maria  souza " })).resolves.toEqual({
      items: [sample.item],
      truncated: false,
    });
    const request = last();
    const url = new URL(request.url);
    expect([request.method, url.pathname, url.search]).toEqual(["POST", "/api/v1/patients/search", ""]);
    expect(await request.clone().json()).toEqual({ query: "maria  souza", includeInactive: false });
    expect(request.headers.get(C.UNIT_HEADER)).toBe(session.activeUnitId);
    expect(request.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    expect(request.headers.get("idempotency-key")).toBeNull();
  });

  it("lista com a busca junto (ADR-0073): POST com o termo e os filtros só no corpo, nunca na URL", async () => {
    const page: C.PatientDirectoryPage = {
      items: [{ ...sample.item, pendingIssues: [], pendingIssuesChecked: true, guardianMatch: null }],
      total: 1,
      page: 1,
      pageSize: 25,
      truncated: false,
    };
    fetchMock.mockResolvedValueOnce(Response.json(page));
    await expect(api().directory({ query: " maria souza ", initial: "M", pageSize: 25 })).resolves.toEqual(page);
    const request = last();
    const url = new URL(request.url);
    expect([request.method, url.pathname, url.search]).toEqual(["POST", "/api/v1/patients/directory", ""]);
    expect(await request.clone().json()).toEqual({
      query: "maria souza",
      initial: "M",
      pageSize: 25,
      page: 1,
      status: "active",
    });
    expect(request.headers.get(C.UNIT_HEADER)).toBe(session.activeUnitId);
    expect(request.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    await expect(api().directory({ query: "ab" })).rejects.toMatchObject({
      problem: { code: "validation_failed", errors: [{ path: "query" }] },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("termo inválido vira validation_failed sem chamar a rede", async () => {
    await expect(api().search({ query: "ab" })).rejects.toMatchObject({
      problem: { code: "validation_failed", errors: [{ path: "query" }] },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leituras com efeito (GET) também levam o cabeçalho anti-CSRF", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(sample.patient));
    await api().get(sample.patient.id);
    expect(last().method).toBe("GET");
    expect(new URL(last().url).pathname).toBe(`/api/v1/patients/${sample.patient.id}`);
    expect(last().headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
  });

  it("criações levam uma Idempotency-Key nova a cada envio", async () => {
    fetchMock.mockImplementation(async () => Response.json(sample.patient, { status: 201 }));
    const body: C.PatientCreateRequest = {
      fullName: "Pessoa Fictícia Teste",
      birthDate: "1990-01-01",
      sex: "female",
      cpf: "529.982.247-25",
      phones: [{ number: "82 98877-1122" }],
    };
    await api().create(body);
    await api().create(body);
    const [first, second] = requests();
    expect(first!.headers.get("idempotency-key")).toMatch(uuid);
    expect(second!.headers.get("idempotency-key")).toMatch(uuid);
    expect(first!.headers.get("idempotency-key")).not.toBe(second!.headers.get("idempotency-key"));
    expect((await first!.clone().json()) as { cpf: string; phones: { number: string }[] }).toMatchObject({
      cpf: "52998224725",
      phones: [{ number: "+5582988771122", whatsapp: false }],
    });

    fetchMock.mockImplementation(async () =>
      Response.json(
        {
          id: LINK,
          guardian: sample.patient.guardians[0]?.guardian ?? {
            id: ID,
            displayName: "Responsável",
            birthDate: null,
            age: null,
            isMinor: false,
            status: "active",
            cpfHint: null,
            phones: [],
          },
          relationship: "other",
          isLegal: false,
          isFinancial: true,
          legalEffective: false,
          createdAt: new Date().toISOString(),
          endedAt: null,
          endReason: null,
        },
        { status: 201 },
      ),
    );
    await api().linkGuardian(ID, { guardianId: LINK, relationship: "other", isLegal: false, isFinancial: true });
    expect(new URL(last().url).pathname).toBe(`/api/v1/patients/${ID}/guardians`);
    expect(last().headers.get("idempotency-key")).toMatch(uuid);
  });

  it("mães já cadastradas (ADR-0040): a prévia é GET com CSRF; a ligação leva o número e uma Idempotency-Key", async () => {
    const preview: C.MotherLinkPreview = {
      minorsWithoutLegalGuardian: 3,
      withoutMotherName: 1,
      linkable: 1,
      motherNotFound: 1,
      ambiguous: 0,
      motherMissingBirthDate: 0,
      notEligible: 0,
      checkedAt: "2026-12-05T12:00:00.000Z",
    };
    fetchMock.mockResolvedValueOnce(Response.json(preview));
    await expect(api().motherLinksPreview()).resolves.toEqual(preview);
    let request = last();
    expect([request.method, new URL(request.url).pathname]).toEqual(["GET", "/api/v1/patients/mother-links/preview"]);
    expect(request.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    expect(request.headers.get(C.UNIT_HEADER)).toBe(session.activeUnitId);

    const result = { linked: 1, skipped: 0, preview: { ...preview, minorsWithoutLegalGuardian: 2, linkable: 0 } };
    fetchMock.mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(Response.json(result));
    await expect(api().applyMotherLinks({ expectedLinkable: 1 })).resolves.toEqual(result);
    request = last();
    expect([request.method, new URL(request.url).pathname]).toEqual(["POST", "/api/v1/patients/mother-links"]);
    expect(await request.clone().json()).toEqual({ expectedLinkable: 1 });
    expect(request.headers.get("idempotency-key")).toMatch(uuid);
    // A mesma chave para repetir o MESMO pedido.
    await api().applyMotherLinks({ expectedLinkable: 1 }, "repetir-o-mesmo-pedido");
    expect(last().headers.get("idempotency-key")).toBe("repetir-o-mesmo-pedido");

    // Zero não vai para a rede.
    await expect(api().applyMotherLinks({ expectedLinkable: 0 })).rejects.toMatchObject({
      problem: { code: "validation_failed" },
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("id fora do formato UUID não vai para a URL (resource.not_found sem chamar a rede)", async () => {
    for (const call of [
      () => api().get("../users"),
      () => api().update("..%2Fusers", { notes: "x x x", version: 1 }),
      () => api().revealIdentifiers("1 OR 1=1"),
      () => api().updateGuardian(ID, "../x", { isFinancial: true }),
      () => api().publishConsentTerm("abc"),
    ]) {
      await expect(call()).rejects.toMatchObject({ problem: { code: "resource.not_found" } });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("erro da API vira ProblemError com os campos; resposta fora do contrato vira internal_error", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(problemFromCode("patient.cpf_duplicate", { existingId: ID }), {
        status: 409,
        headers: { "content-type": "application/problem+json" },
      }),
    );
    const error = await api()
      .create({ fullName: "Pessoa Fictícia", cpf: "529.982.247-25", phones: [{ number: "82 98877-1122" }] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).problem).toMatchObject({ code: "patient.cpf_duplicate", existingId: ID });

    fetchMock.mockResolvedValueOnce(Response.json({ items: [{ id: "x" }], truncated: false }));
    await expect(api().search({ query: "Maria" })).rejects.toMatchObject({ problem: { code: "internal_error" } });
  });
});
