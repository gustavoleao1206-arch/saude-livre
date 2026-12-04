// ADR-0036: o mock da lista completa (`GET /patients`) segue as regras da API: permissão, ordem pelo nome exibido sem
// acento, filtros, páginas com o total e a unidade de fora recusada no campo.
import * as C from "@sl/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProblemError } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";
import { createPatientsMock } from "./data";
import { emptyPerson, getPatientStore, patientMockControls, resetPatientsStore } from "./store";

const sessao = (perfil: "admin" | "recepcao") => getMockSession(perfil);
const chave = (nome: string) => C.normalizePersonName(nome);

describe("mock da lista completa de pacientes (ADR-0036)", () => {
  beforeEach(() => {
    resetPatientsStore();
    patientMockControls.latencyMs = 0;
    const admin = sessao("admin");
    const people = getPatientStore(admin.tenant.id).people;
    people.push(emptyPerson({ fullName: "Carlos Sintético", socialName: "Aaa Social" }));
    people.push(emptyPerson({ fullName: "Ábila Sintética" }, "Arapiraca"));
  });
  afterEach(() => resetPatientsStore());

  it("só com patients.list", async () => {
    await expect(createPatientsMock(sessao("recepcao")).list({})).rejects.toMatchObject({
      problem: { code: "access.forbidden" },
    });
  });

  it("ordem pelo nome exibido sem acento, páginas com o total e filtros", async () => {
    const admin = sessao("admin");
    const api = createPatientsMock(admin);
    const ativos = getPatientStore(admin.tenant.id).people.filter((p) => p.status === "active").length;
    const primeira = await api.list({ pageSize: 25 });
    expect(primeira).toMatchObject({ total: ativos, page: 1, pageSize: 25 });
    expect(primeira.items.slice(0, 2).map((i) => i.displayName)).toEqual(["Aaa Social", "Ábila Sintética"]);
    const chaves = primeira.items.map((i) => chave(i.displayName));
    expect(chaves).toEqual([...chaves].sort());
    expect(JSON.stringify(primeira)).not.toContain("Carlos");

    const alem = await api.list({ pageSize: 25, page: 1_000 });
    expect(alem).toMatchObject({ items: [], total: ativos });
    const letraA = await api.list({ initial: "A" });
    expect(letraA.items.every((i) => chave(i.displayName).startsWith("a"))).toBe(true);
    const arapiraca = admin.units.find((u) => u.name === "Arapiraca")!;
    const daUnidade = await api.list({ registeredUnitId: arapiraca.id });
    expect(daUnidade.items.map((i) => i.registeredUnitName)).toEqual(daUnidade.items.map(() => "Arapiraca"));
    expect(daUnidade.items.map((i) => i.displayName)).toContain("Ábila Sintética");
    const todos = await api.list({ status: "all", pageSize: 100 });
    expect(todos.total).toBe(getPatientStore(admin.tenant.id).people.length);
  });

  it("unidade de fora e query inválida: validation_failed no campo, antes de contar no limite", async () => {
    const api = createPatientsMock(sessao("admin"));
    const erro = await api.list({ registeredUnitId: crypto.randomUUID() }).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ProblemError);
    expect((erro as ProblemError).problem).toMatchObject({
      code: "validation_failed",
      errors: [{ path: "registeredUnitId", message: "Unidade não encontrada" }],
    });
    await expect(api.list({ pageSize: 10 })).rejects.toMatchObject({ problem: { code: "validation_failed" } });
  });

  it("cada página conta no limite de buscas", async () => {
    patientMockControls.limits = { ...patientMockControls.limits, searchesPerHour: 2 };
    const api = createPatientsMock(sessao("admin"));
    await api.list({});
    await api.list({ page: 2 });
    await expect(api.list({})).rejects.toMatchObject({ problem: { code: "patient.usage_limit_reached" } });
  });
});
