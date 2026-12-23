// ADR-0073: o mock da lista com a busca junto (`POST /patients/directory`) segue as regras da API: termo opcional só com
// `patients.list`, procura pelo responsável, total da mesma consulta, pendências com o texto e o limite de buscas.
import * as C from "@sl/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getMockSession } from "@/mocks/session";
import { createPatientsMock } from "./data";
import {
  emptyPerson,
  generatedCpf,
  getPatientStore,
  patientId,
  patientMockControls,
  resetPatientsStore,
} from "./store";

const api = (perfil: "admin" | "recepcao" = "admin") => createPatientsMock(getMockSession(perfil));
const nomes = (p: C.PatientDirectoryPage) => p.items.map((i) => i.displayName);

describe("mock da lista com a busca junto (ADR-0073)", () => {
  beforeEach(() => {
    resetPatientsStore();
    patientMockControls.latencyMs = 0;
  });
  afterEach(() => resetPatientsStore());

  it("sem termo, é a mesma lista; o formato é o do contrato", async () => {
    for (const query of [{}, { pageSize: 25, page: 2 }, { initial: "A" as const }, { status: "all" as const }]) {
      const lista = await api().list(query);
      const agora = C.PatientDirectoryPageSchema.parse(await api().directory(query));
      expect(agora.items.map((i) => i.id)).toEqual(lista.items.map((i) => i.id));
      expect(agora).toMatchObject({ total: lista.total, truncated: false });
    }
  });

  it("acha as crianças pelo nome, CPF e telefone da mãe, depois da própria mãe", async () => {
    const mae = getPatientStore(getMockSession("admin").tenant.id).people[0]!;
    for (const query of ["familia ANA", generatedCpf(1), C.formatPhone(mae.phones[0]!.number)]) {
      const achados = await api().directory({ query });
      expect(nomes(achados), query).toEqual(["Ana Família Exemplo", "Clara Família Exemplo", "Davi Família Exemplo"]);
      expect(achados.items.map((i) => i.guardianMatch?.displayName ?? null)).toEqual([
        null,
        "Ana Família Exemplo",
        "Ana Família Exemplo",
      ]);
    }
  });

  it("a mãe escrita na ficha só vale para o menor", async () => {
    const people = getPatientStore(getMockSession("admin").tenant.id).people;
    const base = { isPatient: true, motherName: "Quitéria Fictícia", sex: "female" as const };
    people.push(
      emptyPerson({ ...base, fullName: "Criança Amostra", birthDate: `${new Date().getUTCFullYear() - 3}-01-01` }),
    );
    people.push(emptyPerson({ ...base, fullName: "Adulta Amostra", birthDate: "1980-01-01" }));
    const achados = await api().directory({ query: "quiteria" });
    expect(achados.items.map((i) => [i.displayName, i.guardianMatch])).toEqual([
      ["Criança Amostra", { source: "mother_on_record", displayName: "Quitéria Fictícia" }],
    ]);
  });

  it("sem patients.list: pede o termo, corta em 50 e não tem página seguinte", async () => {
    const people = getPatientStore(getMockSession("recepcao").tenant.id).people;
    for (let i = 0; i < 53; i++) people.push(emptyPerson({ fullName: "Repetida Amostra" }));
    await expect(api("recepcao").directory({})).rejects.toMatchObject({
      problem: { code: "validation_failed", errors: [{ path: "query" }] },
    });
    await expect(api("recepcao").directory({ query: "repetida", page: 2 })).rejects.toMatchObject({
      problem: { errors: [{ path: "page" }] },
    });
    expect(await api("recepcao").directory({ query: "repetida" })).toMatchObject({ total: 50, truncated: true });
    expect(await api().directory({ query: "repetida" })).toMatchObject({ total: 53, truncated: false });
  });

  it("pendências com o texto; divide o limite de buscas", async () => {
    const davi = (await api().directory({ query: "Davi Família" })).items.find((i) => i.id === patientId(4))!;
    expect(davi).toMatchObject({ pendingIssuesChecked: true, pendingIssues: [{ code: "cpf_pending_minor" }] });
    patientMockControls.limits = { ...patientMockControls.limits, searchesPerHour: 2 };
    await api().directory({});
    await expect(api().search({ query: "Ana" })).rejects.toMatchObject({
      problem: { code: "patient.usage_limit_reached" },
    });
  });
});
