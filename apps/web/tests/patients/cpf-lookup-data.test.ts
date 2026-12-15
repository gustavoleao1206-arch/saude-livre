import { beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createPatientsMock } from "@/mocks/patients/data";
import { generatedCpf, getPatientStore, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { getMockSession } from "@/mocks/session";

beforeEach(() => {
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
});
const input = () => ({ cpf: generatedCpf(100) });
const api = () => createPatientsMock(getMockSession());

it("valida a entrada e exige patients.write", async () => {
  const session = getMockSession();
  session.permissions = [];
  await expect(createPatientsMock(session).cpfLookup(input())).rejects.toMatchObject({ code: "access.forbidden" });
  await expect(api().cpfLookup({ ...input(), cpf: "11111111111" })).rejects.toMatchObject({
    code: "validation_failed",
  });
  // (ADR-0046) A data é opcional; se vier (aba antiga), continua validada.
  await expect(api().cpfLookup({ ...input(), birthDate: "1992-02-31" })).rejects.toMatchObject({
    code: "validation_failed",
  });
  await expect(api().cpfLookup({ cpf: "" })).rejects.toMatchObject({ code: "validation_failed" });
});

it("consulta dados fictícios determinísticos sem guardar CPF ou resultado nem alterar cadastros", async () => {
  const before = structuredClone(getPatientStore());
  const result = await api().cpfLookup(input());
  expect(C.PatientCpfLookupResultSchema.safeParse(result).success).toBe(true);
  expect(result).toMatchObject({ matched: true, situation: null, source: "simulated", socialName: null });
  expect(result.fullName).toBeTruthy();
  expect(result.birthDate).toMatch(/^(19[5-9]\d|200\d)-(0[1-9]|1[0-2])-(0[1-9]|1\d|2[0-8])$/);
  expect(await api().cpfLookup({ ...input(), cpf: C.formatCpf(input().cpf) })).toEqual(result);
  // Aba antiga, com a data: a mesma resposta (a data não é usada).
  expect(await api().cpfLookup({ ...input(), birthDate: "1992-02-02" })).toEqual(result);
  expect((await api().cpfLookup({ ...input(), cpf: generatedCpf(101) })).fullName).not.toBe(result.fullName);
  const { usage, ...data } = getPatientStore();
  const { usage: originalUsage, ...original } = before;
  expect(originalUsage).toEqual({});
  expect(data).toEqual(original);
  expect(usage[getMockSession().user.id]).toEqual({
    cpfLookups: [expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number)],
    searches: [],
    misses: [],
    views: [],
    reveals: [],
    recent: [],
  });
});

it("reproduz a indisponibilidade, o CPF não encontrado e o nome e a data fictícios da API simulada", async () => {
  // Identificadores sintéticos calculados localmente, sem relação com pessoas.
  await expect(api().cpfLookup({ cpf: "99900000188" })).rejects.toMatchObject({
    code: "patient.cpf_lookup_unavailable",
  });
  expect(await api().cpfLookup({ cpf: "00000000191" })).toEqual({
    matched: false,
    fullName: null,
    socialName: null,
    birthDate: null,
    situation: null,
    sex: null,
    motherName: null,
    phones: [],
    email: null,
    address: null,
    source: "simulated",
  });
  // O mesmo CPF da API (apps/api, cpf-lookup.provider.test.ts): os mesmos dados da consulta simulada de lá.
  expect(await api().cpfLookup({ cpf: "52998224725" })).toEqual({
    matched: true,
    fullName: "Heitor Exemplo Souza",
    socialName: null,
    birthDate: "1988-11-20",
    situation: null,
    sex: "male",
    motherName: "Lúcia Teste Simulado",
    phones: [
      { number: "+558233334725", whatsapp: false },
      { number: "+5582999994725", whatsapp: true },
    ],
    email: "pessoa.4725@exemplo.test",
    address: {
      postalCode: "57000000",
      street: "Rua Fictícia do Teste",
      number: "30",
      complement: null,
      district: "Bairro Simulado",
      city: "Maceió",
      uf: "AL",
    },
    source: "simulated",
  });
  // (ADR-0047 e ADR-0048) CPF iniciado em 001: encontrado sem a mãe, os telefones, o e-mail e o endereço.
  expect(await api().cpfLookup({ cpf: "00123456797" })).toMatchObject({
    matched: true,
    motherName: null,
    phones: [],
    email: null,
    address: null,
  });
  // (ADR-0048) O sexo acompanha o primeiro nome, como na API: 111.444.777-35 é "Elisa Fictício da Silva".
  expect(await api().cpfLookup({ cpf: "11144477735" })).toMatchObject({
    fullName: "Elisa Fictício da Silva",
    sex: "female",
  });
});

it("limita a consulta separadamente por pessoa, hora e dia, mesmo ao recriar a fachada", async () => {
  patientMockControls.limits.cpfLookupsPerHour = 1;
  patientMockControls.limits.cpfLookupsPerDay = 2;
  await api().cpfLookup(input());
  await expect(api().cpfLookup(input())).rejects.toMatchObject({ code: "patient.usage_limit_reached" });
  const usage = getPatientStore().usage[getMockSession().user.id]!;
  usage.cpfLookups = [Date.now() - 3_600_001];
  await api().cpfLookup(input());
  usage.cpfLookups = [Date.now() - 3_600_001, Date.now() - 3_600_002];
  await expect(api().cpfLookup(input())).rejects.toMatchObject({ code: "patient.usage_limit_reached" });
  const other = getMockSession();
  other.user.id = "10000000-0000-4000-8000-000000000099";
  await expect(createPatientsMock(other).cpfLookup(input())).resolves.toMatchObject({ matched: true });
  usage.cpfLookups = [Date.now() - 86_400_001];
  await expect(api().cpfLookup(input())).resolves.toMatchObject({ matched: true });
});
