import { beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createPatientsMock } from "@/mocks/patients/data";
import { generatedCpf, getPatientStore, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { getMockSession } from "@/mocks/session";

beforeEach(() => {
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
});
const input = () => ({ cpf: generatedCpf(100), birthDate: "1992-02-02" });
const api = () => createPatientsMock(getMockSession());

it("valida a entrada e exige patients.write", async () => {
  const session = getMockSession();
  session.permissions = [];
  await expect(createPatientsMock(session).cpfLookup(input())).rejects.toMatchObject({ code: "access.forbidden" });
  await expect(api().cpfLookup({ ...input(), cpf: "11111111111" })).rejects.toMatchObject({
    code: "validation_failed",
  });
  await expect(api().cpfLookup({ ...input(), birthDate: "1992-02-31" })).rejects.toMatchObject({
    code: "validation_failed",
  });
});

it("consulta dados fictícios determinísticos sem guardar CPF ou resultado nem alterar cadastros", async () => {
  const before = structuredClone(getPatientStore());
  const result = await api().cpfLookup(input());
  expect(C.PatientCpfLookupResultSchema.safeParse(result).success).toBe(true);
  expect(result).toMatchObject({ matched: true, situation: "regular", source: "simulated", socialName: null });
  expect(result.fullName).toBeTruthy();
  expect(await api().cpfLookup({ ...input(), cpf: C.formatCpf(input().cpf) })).toEqual(result);
  expect((await api().cpfLookup({ ...input(), cpf: generatedCpf(101) })).fullName).not.toBe(result.fullName);
  const { usage, ...data } = getPatientStore();
  const { usage: originalUsage, ...original } = before;
  expect(originalUsage).toEqual({});
  expect(data).toEqual(original);
  expect(usage[getMockSession().user.id]).toEqual({
    cpfLookups: [expect.any(Number), expect.any(Number), expect.any(Number)],
    searches: [],
    misses: [],
    views: [],
    reveals: [],
    recent: [],
  });
});

it("reproduz indisponibilidade, divergência e CPF suspenso da API simulada", async () => {
  // Identificadores sintéticos calculados localmente, sem relação com pessoas.
  await expect(api().cpfLookup({ ...input(), cpf: "99900000188", birthDate: "1992-01-01" })).rejects.toMatchObject({
    code: "patient.cpf_lookup_unavailable",
  });
  expect(await api().cpfLookup({ ...input(), birthDate: "1992-01-01" })).toEqual({
    matched: false,
    fullName: null,
    socialName: null,
    situation: null,
    source: "simulated",
  });
  expect(await api().cpfLookup({ ...input(), cpf: "00000000191" })).toEqual({
    matched: true,
    fullName: "Daniel Fictício da Silva",
    socialName: null,
    situation: "suspended",
    source: "simulated",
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
