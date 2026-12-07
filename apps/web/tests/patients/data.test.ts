import { beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createPatientsMock } from "@/mocks/patients/data";
import {
  emptyPerson,
  generatedCpf,
  generatedCns,
  getPatientStore,
  patientId,
  patientMockControls,
  resetPatientsStore,
} from "@/mocks/patients/store";
import { getMockSession, isNetworkProfile } from "@/mocks/session";
const db = () => getPatientStore();
const api = () => createPatientsMock(getMockSession());
const adult = (n = 100): C.PatientCreateRequest => ({
  fullName: "Pessoa Sintética Nova",
  birthDate: "1992-02-02",
  sex: "not_informed",
  cpf: generatedCpf(n),
  phones: [{ number: "82999998888", whatsapp: true }],
});
const child = (): C.PatientCreateRequest => ({
  fullName: "Criança Sintética Nova",
  birthDate: `${new Date().getUTCFullYear() - 5}-05-10`,
  sex: "female",
  cpfPending: true,
  guardians: [{ guardianId: patientId(1), relationship: "mother", isLegal: true, isFinancial: true }],
});
const code = (code: C.ProblemCode, path?: string) => ({
  code,
  ...(path ? { problem: { errors: expect.arrayContaining([expect.objectContaining({ path })]) } } : {}),
});
beforeEach(() => {
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
});

describe("Massa, respostas e permissões", () => {
  it("gera 40 pessoas sintéticas e todas as respostas no contrato, sem identificadores nos GETs", async () => {
    expect(db().people).toHaveLength(40);
    for (const p of db().people) {
      if (p.cpf) expect(C.isValidCpf(p.cpf)).toBe(true);
      if (p.cns) expect(C.isValidCns(p.cns)).toBe(true);
      const response = C.PatientSchema.parse(await api().get(p.id));
      expect(response).not.toHaveProperty("cpf");
      expect(response).not.toHaveProperty("cns");
    }
    C.PatientRecentListSchema.parse(await api().recent());
    C.PatientPageSchema.parse(await api().list({ status: "all", pageSize: 100 }));
    C.PatientSearchResultSchema.parse(await api().search({ query: "Exemplo" }));
    C.PatientIdentifiersSchema.parse(await api().revealIdentifiers(patientId(1)));
    C.PatientConsentsSchema.parse(await api().consents(patientId(3)));
    C.ConsentTermListSchema.parse(await api().consentTerms());
  });
  it("nega cada operação sem a permissão da rota", async () => {
    const session = getMockSession("aplicador");
    session.permissions = [];
    const a = createPatientsMock(session);
    const calls = [
      () => a.search({ query: "Ana" }),
      () => a.get(patientId(1)),
      () => a.recent(),
      () => a.list({}),
      () => a.create(adult()),
      () => a.update(patientId(1), { version: 1, notes: "Teste" }),
      () => a.duplicateCheck(adult()),
      () => a.revealIdentifiers(patientId(1)),
      () => a.inactivate(patientId(1), { version: 1, reason: "titular_request" }),
      () => a.reactivate(patientId(1), { version: 1 }),
      () => a.linkGuardian(patientId(1), child().guardians![0]!),
      () => a.updateGuardian(patientId(1), patientId(101), { isLegal: false }),
      () => a.endGuardian(patientId(1), patientId(101), { reason: "Teste" }),
      () => a.consents(patientId(1)),
      () => a.recordConsent(patientId(1), { purpose: "promotions", channels: [], givenBy: "self", method: "digital" }),
      () => a.consentTerms(),
      () => a.draftConsentTerm({ purpose: "promotions", body: "Texto fictício de demonstração" }),
      () => a.publishConsentTerm(patientId(200)),
    ];
    for (const call of calls) await expect(call()).rejects.toMatchObject(code("access.forbidden"));
  });
  it("valida o corpo antes das regras, com caminhos de pessoas aninhadas", async () => {
    const input = child();
    input.guardians = [
      { newGuardian: { ...adult(), cpf: "123" }, relationship: "mother", isLegal: true, isFinancial: true },
    ];
    await expect(api().create(input)).rejects.toMatchObject(code("validation_failed", "guardians.0.newGuardian.cpf"));
    await expect(api().update(patientId(999), { version: 0, cpf: "123" })).rejects.toMatchObject(
      code("validation_failed", "cpf"),
    );
  });
});
describe("Busca, recentes e limites por usuário", () => {
  it("classifica nomes, nome social, CPF, CNS, telefone e documento estrangeiro", async () => {
    expect((await api().search({ query: "familia ANA" })).items[0]?.id).toBe(patientId(1));
    expect((await api().search({ query: "Alex" })).items[0]?.displayName).toBe("Alex Exemplo");
    for (const query of [generatedCpf(1), generatedCns(1), "82990000000"])
      expect((await api().search({ query })).items.map((p) => p.id)).toContain(patientId(1));
    expect(
      (await api().search({ foreignDocument: { type: "passport", country: "pt", number: "demo-ex123" } })).items[0]?.id,
    ).toBe(patientId(6));
    await expect(api().search({ query: "An" })).rejects.toMatchObject(code("validation_failed", "query"));
  });
  it("junta CPF e telefone, filtra nascimento e inativos, ordena prefixo e limita em 50", async () => {
    const phoneCpf = Array.from({ length: 1000 }, (_, i) => generatedCpf(9000000 + i)).find((v) => C.normalizePhone(v));
    expect(phoneCpf).toBeTruthy();
    db().people[0]!.cpf = phoneCpf!;
    db().people[1]!.phones = [{ number: C.normalizePhone(phoneCpf!)!, whatsapp: false }];
    expect((await api().search({ query: phoneCpf! })).items).toHaveLength(2);
    expect((await api().search({ query: "Lia Exemplo" })).items.map((p) => p.id)).not.toContain(patientId(12));
    expect((await api().search({ query: "Lia Exemplo", includeInactive: true })).items.map((p) => p.id)).toContain(
      patientId(12),
    );
    expect((await api().search({ query: "Família", birthDate: db().people[0]!.birthDate! })).items).toHaveLength(1);
    for (let i = 0; i < 55; i++)
      db().people.push(
        emptyPerson({ fullName: i === 0 ? "Nome Busca" : "Teste Nome Busca", cpf: generatedCpf(200 + i) }),
      );
    const result = await api().search({ query: "Nome Busca" });
    expect(result.truncated).toBe(true);
    expect(result.items).toHaveLength(50);
    expect(result.items[0]?.displayName).toBe("Nome Busca");
  });
  it("guarda os 20 últimos diferentes e limita apenas novas aberturas", async () => {
    expect((await api().recent()).items).toEqual([]);
    for (let i = 1; i <= 22; i++) await api().get(patientId(i));
    await api().get(patientId(4));
    const recent = await api().recent();
    expect(recent.items).toHaveLength(20);
    expect(recent.items[0]?.id).toBe(patientId(4));
    patientMockControls.limits.viewsPerDay = 22;
    await api().get(patientId(4));
    await expect(api().get(patientId(23))).rejects.toMatchObject(code("patient.usage_limit_reached"));
    await expect(api().get(patientId(900))).rejects.toMatchObject(code("resource.not_found"));
  });
  it("separa limites por usuário; retorna prazo e renova janela", async () => {
    patientMockControls.limits.searchesPerHour = 1;
    await api().search({ query: "Ana" });
    await expect(api().search({ query: "Ana" })).rejects.toMatchObject({
      code: "patient.usage_limit_reached",
      problem: { retryAfterSeconds: expect.any(Number) },
    });
    await createPatientsMock(getMockSession("recepcao")).search({ query: "Ana" });
    db().usage[getMockSession().user.id]!.searches = [Date.now() - 3_600_001];
    await api().search({ query: "Ana" });
  });
  it("limita identificadores sem resultado e revelações por hora e por dia", async () => {
    patientMockControls.limits.missesPerDay = 1;
    await api().search({ query: generatedCpf(800) });
    await expect(api().search({ query: generatedCpf(801) })).rejects.toMatchObject(code("patient.usage_limit_reached"));
    await api().search({ query: "Ana" });
    patientMockControls.limits.revealsPerHour = 1;
    await api().revealIdentifiers(patientId(1));
    await expect(api().revealIdentifiers(patientId(1))).rejects.toMatchObject(code("patient.usage_limit_reached"));
    db().usage[getMockSession().user.id]!.reveals = [Date.now() - 3_600_001];
    patientMockControls.limits.revealsPerDay = 1;
    await expect(api().revealIdentifiers(patientId(1))).rejects.toMatchObject(code("patient.usage_limit_reached"));
  });
});
describe("Cadastro, duplicidade, edição e pendências", () => {
  it.each([
    ["birthDate", { birthDate: null }],
    ["sex", { sex: null }],
    ["phones", { phones: [] }],
    ["cpfPending", { cpf: null, cpfPending: true }],
  ] satisfies [string, Partial<C.PatientCreateRequest>][])("valida campo %s por papel", async (path, change) => {
    await expect(api().create({ ...adult(), ...change })).rejects.toMatchObject(code("validation_failed", path));
  });
  it("permite pagador sem nascimento/sexo, mas exige nascimento de responsável legal novo", async () => {
    C.PatientSchema.parse(await api().create({ ...adult(), isPatient: false, birthDate: null, sex: null }));
    const input = child();
    input.guardians = [
      {
        newGuardian: { ...adult(101), isPatient: false, birthDate: null },
        relationship: "mother",
        isLegal: true,
        isFinancial: false,
      },
    ];
    await expect(api().create(input)).rejects.toMatchObject(
      code("validation_failed", "guardians.0.newGuardian.birthDate"),
    );
  });
  it("idade e futuro seguem o fuso da unidade", async () => {
    const session = getMockSession();
    session.units[0]!.timezone = "America/Rio_Branco";
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Rio_Branco",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const date = new Date(`${today}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 1);
    await expect(
      createPatientsMock(session).create({ ...child(), birthDate: date.toISOString().slice(0, 10) }),
    ).rejects.toMatchObject(code("validation_failed", "birthDate"));
    db().people[0]!.birthDate = `${Number(today.slice(0, 4)) - 18}${today.slice(4)}`;
    expect((await createPatientsMock(session).get(patientId(1))).age).toBe(18);
  });
  it.each([
    ["cpf", { cpf: generatedCpf(11) }, "patient.cpf_duplicate"],
    ["cns", { cns: generatedCns(11) }, "patient.cns_duplicate"],
    [
      "foreignDocument.number",
      { foreignDocument: { type: "passport", country: "PT", number: "DEMOEX123" } },
      "patient.foreign_document_duplicate",
    ],
  ] as const)("bloqueia identificador %s inclusive em inativos", async (path, changes, error) => {
    await expect(api().create({ ...adult(), ...changes })).rejects.toMatchObject(code(error, path));
  });
  it("cria criança e mãe na mesma operação e mostra dependente na mãe", async () => {
    const input = child();
    input.guardians = [
      {
        newGuardian: { ...adult(), fullName: "Mãe Sintética Nova", isPatient: false },
        relationship: "mother",
        isLegal: true,
        isFinancial: true,
      },
    ];
    const p = C.PatientSchema.parse(await api().create(input));
    expect(p.version).toBe(1);
    expect(p.registeredUnitName).toBe("Ponta Verde");
    expect(p.guardians[0]?.legalEffective).toBe(true);
    const mother = await api().get(p.guardians[0]!.guardian.id);
    expect(mother.dependents[0]?.dependent.id).toBe(p.id);
  });
  it("recusa identificadores aninhados, rollback e duplicados dentro do corpo", async () => {
    const input = child();
    input.guardians = [
      { newGuardian: { ...adult(), cpf: generatedCpf(1) }, relationship: "mother", isLegal: true, isFinancial: true },
    ];
    await expect(api().create(input)).rejects.toMatchObject({
      ...code("patient.cpf_duplicate", "guardians.0.newGuardian.cpf"),
      problem: { existingId: patientId(1), errors: [expect.objectContaining({ path: "guardians.0.newGuardian.cpf" })] },
    });
    expect(db().people).toHaveLength(40);
    input.guardians = [0, 1].map(() => ({
      newGuardian: adult(),
      relationship: "mother",
      isLegal: true,
      isFinancial: true,
    }));
    await expect(api().create(input)).rejects.toMatchObject(
      code("patient.cpf_duplicate", "guardians.1.newGuardian.cpf"),
    );
    expect(db().people).toHaveLength(40);
  });
  it("reconhece provável nome/data, data/mãe/palavra, exclui marcado duplicado e excludeId", async () => {
    const p = db().people[0]!;
    const check = await api().duplicateCheck({ fullName: p.fullName, birthDate: p.birthDate, cpf: generatedCpf(800) });
    C.PatientDuplicateCheckResultSchema.parse(check);
    expect(check.possible[0]?.id).toBe(p.id);
    expect(Object.keys(check.possible[0]!)).toHaveLength(7);
    expect(
      (await api().duplicateCheck({ fullName: "Outra Ana", birthDate: p.birthDate, motherName: p.motherName }))
        .possible[0]?.reason,
    ).toBe("birth_date_and_mother");
    expect(
      (await api().duplicateCheck({ fullName: p.fullName, birthDate: p.birthDate, excludeId: p.id })).possible,
    ).toEqual([]);
    const dup = db().people[10]!;
    expect((await api().duplicateCheck({ fullName: dup.fullName, birthDate: dup.birthDate })).possible).toEqual([]);
  });
  it("exige confirmação e repete a provável duplicidade para responsáveis novos", async () => {
    const p = db().people[0]!,
      values = { ...adult(), fullName: p.fullName, birthDate: p.birthDate };
    await expect(api().create(values)).rejects.toMatchObject(code("patient.possible_duplicate"));
    await api().create({ ...values, acknowledgedDuplicateIds: [p.id] });
    await expect(
      api().linkGuardian(patientId(4), {
        newGuardian: { ...adult(101), fullName: p.fullName, birthDate: p.birthDate },
        relationship: "mother",
        isLegal: true,
        isFinancial: true,
      }),
    ).rejects.toMatchObject(code("patient.possible_duplicate"));
  });
  it("recusa menor sem responsável, parentesco incompatível e responsável inexistente", async () => {
    await expect(api().create({ ...child(), guardians: [] })).rejects.toMatchObject(
      code("patient.guardian_required", "guardians"),
    );
    await expect(
      api().create({
        ...child(),
        guardians: [
          ...child().guardians!,
          { guardianId: patientId(2), relationship: "curator", isLegal: true, isFinancial: false },
        ],
      }),
    ).rejects.toMatchObject(code("patient.guardian_invalid", "guardians.1.relationship"));
    await expect(
      api().create({
        ...child(),
        guardians: [
          ...child().guardians!,
          { guardianId: patientId(900), relationship: "other", isLegal: false, isFinancial: true },
        ],
      }),
    ).rejects.toMatchObject(code("patient.guardian_invalid", "guardians.1.guardianId"));
  });
  it("respeita versão/inativo e alterações parciais de cadastro antigo", async () => {
    await expect(api().update(patientId(1), { version: 99, notes: "Teste" })).rejects.toMatchObject(
      code("resource.version_conflict"),
    );
    await expect(api().update(patientId(11), { version: 1, notes: "Teste" })).rejects.toMatchObject(
      code("patient.inactive"),
    );
    const p = await api().update(patientId(10), { version: 1, notes: "Cadastro antigo" });
    expect(p.version).toBe(2);
    expect(p.pendingIssues.map((i) => i.code)).toEqual(
      expect.arrayContaining(["cpf_missing", "phone_missing", "birth_date_missing", "sex_missing"]),
    );
    await expect(api().update(patientId(1), { version: 1, cpf: null })).rejects.toMatchObject(
      code("validation_failed", "cpf"),
    );
    const childWithCpf = await api().update(patientId(4), { version: 1, cpf: generatedCpf(800) });
    expect(childWithCpf.cpfPending).toBe(false);
  });
  it("mudança para menor exige responsável na mesma edição; data adulta torna mãe inefetiva", async () => {
    await expect(api().update(patientId(1), { version: 1, birthDate: child().birthDate })).rejects.toMatchObject(
      code("patient.guardian_required"),
    );
    const p = await api().update(patientId(20), {
      version: 1,
      birthDate: child().birthDate,
      guardians: child().guardians,
    });
    expect(p.guardians[0]?.legalEffective).toBe(true);
    const grown = await api().update(patientId(3), { version: 1, birthDate: "2000-01-01", phones: adult().phones });
    expect(grown.guardians.every((g) => !g.legalEffective)).toBe(true);
  });
});
describe("Vínculos, inativação e unificação", () => {
  it("recusa ciclo, vínculo repetido, inativo, mais de quatro e link de outra pessoa", async () => {
    const link = { guardianId: patientId(3), relationship: "other" as const, isLegal: false, isFinancial: true };
    await expect(api().linkGuardian(patientId(1), link)).rejects.toMatchObject(code("patient.guardian_invalid"));
    await expect(api().linkGuardian(patientId(3), child().guardians![0]!)).rejects.toMatchObject(
      code("patient.guardian_invalid"),
    );
    await expect(api().linkGuardian(patientId(11), link)).rejects.toMatchObject(code("patient.inactive"));
    await api().linkGuardian(patientId(3), { ...link, guardianId: patientId(6) });
    await expect(api().linkGuardian(patientId(3), { ...link, guardianId: patientId(7) })).rejects.toMatchObject(
      code("patient.guardian_invalid"),
    );
    await expect(api().endGuardian(patientId(4), patientId(101), { reason: "Teste" })).rejects.toMatchObject(
      code("resource.not_found"),
    );
  });
  it("preserva o último legal em encerramento, alteração e inativação; aceita óbito", async () => {
    await expect(api().endGuardian(patientId(4), patientId(102), { reason: "Encerrar teste" })).rejects.toMatchObject(
      code("patient.last_legal_guardian"),
    );
    await expect(api().updateGuardian(patientId(4), patientId(102), { isLegal: false })).rejects.toMatchObject(
      code("patient.last_legal_guardian"),
    );
    await expect(
      api().updateGuardian(patientId(4), patientId(102), { relationship: "grandparent" }),
    ).rejects.toMatchObject(code("patient.guardian_invalid", "relationship"));
    await expect(api().inactivate(patientId(1), { version: 1, reason: "titular_request" })).rejects.toMatchObject(
      code("patient.last_legal_guardian"),
    );
    await api().inactivate(patientId(1), { version: 1, reason: "deceased", deceasedOn: "2026-01-01" });
    expect((await api().get(patientId(4))).pendingIssues.map((i) => i.code)).toContain("legal_guardian_missing");
    await expect(
      createPatientsMock(getMockSession("recepcao")).reactivate(patientId(1), { version: 2 }),
    ).rejects.toMatchObject(code("access.forbidden"));
    expect((await api().reactivate(patientId(1), { version: 2 })).status).toBe("active");
  });
  it("encerra com outro legal, guarda histórico e não permite alteração posterior", async () => {
    C.GuardianLinkSchema.parse(await api().endGuardian(patientId(3), patientId(101), { reason: "A pedido" }));
    expect((await api().get(patientId(3))).endedGuardians).toHaveLength(1);
    await expect(api().updateGuardian(patientId(3), patientId(101), { isLegal: true })).rejects.toMatchObject(
      code("patient.guardian_invalid"),
    );
  });
  it("valida destino e transfere identificadores, dependentes e interseção de consentimentos", async () => {
    for (const target of [patientId(1), patientId(11), patientId(3), patientId(999)])
      await expect(
        api().inactivate(patientId(1), { version: 1, reason: "duplicate", duplicateOfId: target }),
      ).rejects.toMatchObject(code("patient.invalid_duplicate_target"));
    db().people[1]!.cpf = null;
    await api().recordConsent(patientId(2), {
      purpose: "vaccination_reminders",
      channels: ["whatsapp", "sms"],
      termId: patientId(200),
      givenBy: "self",
      method: "digital",
    });
    await api().inactivate(patientId(1), { version: 1, reason: "duplicate", duplicateOfId: patientId(2) });
    expect((await api().revealIdentifiers(patientId(2))).cpf).toBe(generatedCpf(1));
    expect((await api().get(patientId(2))).dependents.some((l) => l.dependent.id === patientId(4))).toBe(true);
    const consent = await api().consents(patientId(2));
    expect(consent.history[0]).toMatchObject({ channels: ["whatsapp"], origin: "duplicate_merge" });
  });
});
describe("Consentimentos e termos", () => {
  const consent: C.ConsentRecordRequest = {
    purpose: "promotions",
    channels: ["sms"],
    termId: patientId(201),
    givenBy: "self",
    method: "verbal_in_person",
  };
  it("exige responsável efetivo do menor e termo publicado da finalidade", async () => {
    await expect(api().recordConsent(patientId(3), consent)).rejects.toMatchObject(code("consent.guardian_required"));
    await expect(
      api().recordConsent(patientId(3), { ...consent, givenBy: "guardian", givenByGuardianId: patientId(5) }),
    ).rejects.toMatchObject(code("consent.guardian_required"));
    C.ConsentEventSchema.parse(
      await api().recordConsent(patientId(3), { ...consent, givenBy: "guardian", givenByGuardianId: patientId(1) }),
    );
    await expect(api().recordConsent(patientId(1), { ...consent, termId: patientId(200) })).rejects.toMatchObject(
      code("consent.term_invalid"),
    );
  });
  it("consentimento inicial é atômico e aponta o novo responsável", async () => {
    const input = child();
    input.initialConsents = [{ ...consent, givenBy: "guardian", givenByGuardianIndex: 0 }];
    const p = await api().create(input);
    expect((await api().consents(p.id)).history[0]?.givenByGuardian?.id).toBe(patientId(1));
    input.initialConsents[0]!.termId = patientId(200);
    const count = db().people.length;
    await expect(api().create({ ...input, fullName: "Outra Criança Sintética" })).rejects.toMatchObject(
      code("consent.term_invalid"),
    );
    expect(db().people).toHaveLength(count);
  });
  it("calcula cada bloqueio, volta ao cadastro aos 18 e aceita revogação do inativo", async () => {
    // Sem registro, o cadastro autoriza (ADR-0043).
    expect((await api().consents(patientId(1))).current.find((c) => c.purpose === "promotions")?.authorized).toBe(true);
    await api().recordConsent(patientId(1), consent);
    db().people[0]!.phones = [];
    expect(
      (await api().consents(patientId(1))).current.find((c) => c.purpose === "promotions" && c.channel === "sms")
        ?.blockedBy,
    ).toBe("no_contact");
    db().people[0]!.status = "inactive";
    expect(
      (await api().consents(patientId(1))).current.find((c) => c.purpose === "promotions" && c.channel === "sms")
        ?.blockedBy,
    ).toBe("inactive");
    await expect(api().recordConsent(patientId(1), { ...consent, channels: ["sms", "email"] })).rejects.toMatchObject(
      code("patient.inactive"),
    );
    await api().recordConsent(patientId(1), { ...consent, channels: [] });
    // O "não quero receber" vale também para o inativo.
    expect(
      (await api().consents(patientId(1))).current.filter((c) => c.purpose === "promotions").some((c) => c.authorized),
    ).toBe(false);
    db().people[2]!.birthDate = "2000-01-01";
    expect(
      (await api().consents(patientId(3))).current.find(
        (c) => c.channel === "whatsapp" && c.purpose === "vaccination_reminders",
      ),
    ).toMatchObject({ authorized: true });
  });
  it("oculta rascunhos de perfis de unidade e mantém publicação idempotente", async () => {
    const draft = await api().draftConsentTerm({
      purpose: "promotions",
      body: "Novo termo fictício para testes locais",
    });
    C.ConsentTermSchema.parse(draft);
    expect(draft.version).toBe(2);
    // Um termo publicado por finalidade (contratos 0.12.0: três finalidades); o rascunho novo não aparece.
    expect((await createPatientsMock(getMockSession("recepcao")).consentTerms()).items).toHaveLength(3);
    await expect(api().recordConsent(patientId(1), { ...consent, termId: draft.id })).rejects.toMatchObject(
      code("consent.term_invalid"),
    );
    const published = await api().publishConsentTerm(draft.id);
    expect(published.status).toBe("published");
    expect(await api().publishConsentTerm(draft.id)).toEqual(published);
  });
});

it("edição repete duplicidade dos responsáveis novos com caminho aninhado", async () => {
  const g = {
    newGuardian: { ...adult(), isPatient: false, cpf: generatedCpf(1) },
    relationship: "mother" as const,
    isLegal: true,
    isFinancial: true,
  };
  await expect(api().update(patientId(4), { version: 1, guardians: [g] })).rejects.toMatchObject(
    code("patient.cpf_duplicate", "guardians.0.newGuardian.cpf"),
  );
  g.newGuardian.cpf = generatedCpf(100);
  g.newGuardian.fullName = "Ana Família Exemplo";
  g.newGuardian.birthDate = "1980-03-12";
  await expect(api().update(patientId(4), { version: 1, guardians: [g] })).rejects.toMatchObject(
    code("patient.possible_duplicate"),
  );
  const updated = await api().update(patientId(4), {
    version: 1,
    guardians: [g],
    acknowledgedDuplicateIds: [patientId(1)],
  });
  expect(updated.guardians).toHaveLength(2);
  expect(updated.version).toBe(2);
});
it("pendência de menor após óbito não impede corrigir observações", async () => {
  await api().inactivate(patientId(1), { version: 1, reason: "deceased", deceasedOn: "2025-01-01" });
  const updated = await api().update(patientId(4), { version: 1, notes: "Providenciar novo vínculo" });
  expect(updated.pendingIssues.map((i) => i.code)).toContain("legal_guardian_missing");
});
it("responsável adolescente é aceito e não ganha vínculo fictício próprio", async () => {
  const input = child();
  input.guardians = [
    {
      newGuardian: { ...adult(), isPatient: false, birthDate: `${new Date().getUTCFullYear() - 16}-01-01` },
      relationship: "mother",
      isLegal: true,
      isFinancial: true,
    },
  ];
  const p = await api().create(input);
  expect(p.guardians[0]?.guardian.isMinor).toBe(true);
  expect(p.guardians[0]?.legalEffective).toBe(true);
});
it("limites e massa são isolados entre tenants e novas instâncias preservam contadores", async () => {
  patientMockControls.limits.searchesPerHour = 1;
  await api().search({ query: "Ana" });
  await expect(createPatientsMock(getMockSession()).search({ query: "Ana" })).rejects.toMatchObject(
    code("patient.usage_limit_reached"),
  );
  const session = getMockSession();
  session.tenant.id = patientId(999);
  expect((await createPatientsMock(session).search({ query: "Ana" })).items.length).toBeGreaterThan(0);
});
it("rascunhos continuam restritos à rede mesmo com permissão em perfil de unidade", async () => {
  const session = getMockSession("gerente");
  session.permissions.push("admin.settings.manage");
  await expect(
    createPatientsMock(session).draftConsentTerm({
      purpose: "promotions",
      body: "Termo fictício para demonstrar restrição",
    }),
  ).rejects.toMatchObject(code("access.forbidden"));
});

describe("Regressões da revisão — rodada 2", () => {
  it("após óbito permite editar/encerrar vínculo financeiro e encerrar o legal sem efeito", async () => {
    const grandmother = await api().linkGuardian(patientId(4), {
      guardianId: patientId(5),
      relationship: "grandparent",
      isLegal: false,
      isFinancial: true,
    });
    await api().inactivate(patientId(1), { version: 1, reason: "deceased", deceasedOn: "2026-01-01" });
    expect((await api().updateGuardian(patientId(4), grandmother.id, { relationship: "other" })).relationship).toBe(
      "other",
    );
    expect(
      (await api().endGuardian(patientId(4), grandmother.id, { reason: "Fim do vínculo financeiro" })).endedAt,
    ).not.toBeNull();
    expect(
      (await api().endGuardian(patientId(4), patientId(102), { reason: "Responsável falecida" })).endedAt,
    ).not.toBeNull();
    expect((await api().get(patientId(4))).pendingIssues.map((i) => i.code)).toContain("legal_guardian_missing");
  });
  it("inativar responsável financeiro não bloqueia menor que já estava sem legal", async () => {
    await api().linkGuardian(patientId(4), {
      guardianId: patientId(5),
      relationship: "grandparent",
      isLegal: false,
      isFinancial: true,
    });
    await api().inactivate(patientId(1), { version: 1, reason: "deceased", deceasedOn: "2026-01-01" });
    expect((await api().inactivate(patientId(5), { version: 1, reason: "titular_request" })).status).toBe("inactive");
  });
  it("legal existente sem nascimento falha no guardianId, mas financeiro é aceito", async () => {
    db().people[4]!.birthDate = null;
    const link: C.GuardianInput = {
      guardianId: patientId(5),
      relationship: "mother",
      isLegal: true,
      isFinancial: true,
    };
    const error = (path: string) => ({
      code: "patient.guardian_invalid",
      problem: { errors: [{ path, message: "Informe antes a data de nascimento deste responsável legal" }] },
    });
    await expect(api().linkGuardian(patientId(4), link)).rejects.toMatchObject(error("guardianId"));
    await expect(api().create({ ...child(), guardians: [link] })).rejects.toMatchObject(
      error("guardians.0.guardianId"),
    );
    const financial = await api().linkGuardian(patientId(4), { ...link, isLegal: false });
    expect(financial.legalEffective).toBe(false);
    await expect(api().updateGuardian(patientId(4), financial.id, { isLegal: true })).rejects.toMatchObject(
      error("guardianId"),
    );
    expect(
      (await api().create({ ...adult(), guardians: [{ ...link, isLegal: false }] })).guardians[0]?.isFinancial,
    ).toBe(true);
  });
  it("reativação de ativo recusa sem alterar o cadastro e ainda confere versão", async () => {
    const before = await api().get(patientId(20));
    await expect(api().reactivate(before.id, { version: before.version })).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: [{ path: "", message: "O cadastro já está ativo" }] },
    });
    expect(await api().get(before.id)).toEqual(before);
    await expect(api().reactivate(before.id, { version: 99 })).rejects.toMatchObject(code("resource.version_conflict"));
  });
  it("perfil define rede independentemente do rótulo e mantém rascunhos restritos", async () => {
    const admin = getMockSession();
    admin.user.roleLabel = "Rótulo alterado";
    expect(isNetworkProfile(admin)).toBe(true);
    const network = createPatientsMock(admin);
    expect((await network.reactivate(patientId(12), { version: 1 })).status).toBe("active");
    const draft = await network.draftConsentTerm({
      purpose: "promotions",
      body: "Termo fictício em rascunho para teste",
    });
    expect((await network.consentTerms()).items.map((t) => t.id)).toContain(draft.id);
    const unit = getMockSession("recepcao");
    unit.user.roleLabel = "Administradora";
    unit.permissions.push("admin.settings.manage");
    expect(isNetworkProfile(unit)).toBe(false);
    await network.inactivate(patientId(12), { version: 2, reason: "deceased", deceasedOn: "2026-01-01" });
    await expect(createPatientsMock(unit).reactivate(patientId(12), { version: 3 })).rejects.toMatchObject(
      code("access.forbidden"),
    );
    expect((await createPatientsMock(unit).consentTerms()).items.map((t) => t.id)).not.toContain(draft.id);
    admin.permissions = admin.permissions.filter((p) => p !== "admin.settings.manage");
    expect((await createPatientsMock(admin).consentTerms()).items.map((t) => t.id)).not.toContain(draft.id);
  });
  it("unificação aceita mais de quatro responsáveis no cadastro correto", async () => {
    for (const guardian of [22, 23, 24, 25])
      await api().linkGuardian(patientId(20), {
        guardianId: patientId(guardian),
        relationship: "other",
        isLegal: false,
        isFinancial: true,
      });
    await api().linkGuardian(patientId(21), {
      guardianId: patientId(26),
      relationship: "other",
      isLegal: false,
      isFinancial: true,
    });
    await api().inactivate(patientId(21), { version: 2, reason: "duplicate", duplicateOfId: patientId(20) });
    const merged = C.PatientSchema.parse(await api().get(patientId(20)));
    expect(merged.guardians).toHaveLength(5);
    expect(new Set(merged.guardians.map((g) => g.guardian.id)).size).toBe(5);
  });
  it("latência padrão varia entre 200 e 400 ms", async () => {
    vi.useFakeTimers();
    patientMockControls.latencyMs = null;
    const random = vi.spyOn(Math, "random");
    try {
      for (const [value, duration] of [
        [0, 200],
        [0.999, 400],
      ] as const) {
        random.mockReturnValue(value);
        let resolved = false;
        const request = api()
          .recent()
          .then(() => {
            resolved = true;
          });
        await vi.advanceTimersByTimeAsync(duration - 1);
        expect(resolved).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await request;
        expect(resolved).toBe(true);
      }
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("As mães já cadastradas como responsáveis (ADR-0040)", () => {
  const year = new Date().getUTCFullYear();
  /** Um menor sem responsável (como a carga inicial) e a mãe adulta, gravados direto na massa. */
  const seed = (motherName: string | null, mothers: Partial<C.NewPersonInput>[] = []) => {
    const ids = mothers.map((m, i) => {
      const mother = emptyPerson({
        fullName: "Ana Lúcia Sintética Mãe",
        birthDate: `${year - 33}-03-03`,
        sex: "female",
        cpf: generatedCpf(700 + i),
        ...m,
      } as C.NewPersonInput);
      db().people.push(mother);
      return mother.id;
    });
    const child = emptyPerson({
      fullName: "Bruno Sintético Filho",
      birthDate: `${year - 4}-04-04`,
      sex: "male",
      cpfPending: true,
      ...(motherName ? { motherName } : {}),
    } as C.NewPersonInput);
    db().people.push(child);
    return { child: child.id, mothers: ids };
  };
  const previewOf = async () => C.MotherLinkPreviewSchema.parse(await api().motherLinksPreview());

  it("sugere a mãe pelo nome normalizado; homônimas, sem data e não encontrada não ligam", async () => {
    const found = seed("ANA LUCIA SINTETICA MAE", [{}]);
    const view = await api().get(found.child);
    expect(view.motherSuggestion).toMatchObject({ outcome: "linkable", mother: { id: found.mothers[0] } });

    resetPatientsStore();
    const twins = seed("Ana Lúcia Sintética Mãe", [{}, { birthDate: `${year - 40}-01-01` }]);
    expect((await api().get(twins.child)).motherSuggestion).toEqual({ outcome: "ambiguous", mother: null });

    resetPatientsStore();
    const noDate = seed("Ana Lúcia Sintética Mãe", [{ birthDate: undefined }]);
    expect((await api().get(noDate.child)).motherSuggestion).toMatchObject({
      outcome: "mother_missing_birth_date",
      mother: { id: noDate.mothers[0] },
    });

    resetPatientsStore();
    const missing = seed("Mãe Não Cadastrada Sintética");
    expect((await api().get(missing.child)).motherSuggestion).toEqual({ outcome: "mother_not_found", mother: null });
    const adult = db().people.find(
      (p) => p.birthDate && !C.isMinorOn(p.birthDate, new Date().toISOString().slice(0, 10)),
    );
    expect((await api().get(adult!.id)).motherSuggestion).toBeNull();
  });

  it("prévia e ligação com o número da prévia; o número errado não liga nada", async () => {
    const before = await previewOf();
    const found = seed("Ana Lúcia Sintética Mãe", [{}]);
    const preview = await previewOf();
    expect(preview.linkable).toBe(before.linkable + 1);
    expect(preview.minorsWithoutLegalGuardian).toBe(before.minorsWithoutLegalGuardian + 1);

    await expect(api().applyMotherLinks({ expectedLinkable: preview.linkable + 1 })).rejects.toMatchObject(
      code("patient.mother_links_changed"),
    );
    expect(db().links.filter((l) => l.patientId === found.child)).toHaveLength(0);

    const result = C.MotherLinkResultSchema.parse(await api().applyMotherLinks({ expectedLinkable: preview.linkable }));
    expect(result).toMatchObject({ linked: preview.linkable, skipped: 0, preview: { linkable: 0 } });
    expect(db().links.find((l) => l.patientId === found.child)).toMatchObject({
      guardianId: found.mothers[0],
      relationship: "mother",
      isLegal: true,
      isFinancial: true,
    });
    const view = await api().get(found.child);
    expect(view.motherSuggestion).toBeNull();
    expect(view.guardians[0]?.legalEffective).toBe(true);
  });

  it("só o administrador da rede (`admin.data.import`) vê a prévia e liga", async () => {
    for (const profile of ["recepcao", "gerente"] as const) {
      const other = createPatientsMock(getMockSession(profile));
      await expect(other.motherLinksPreview()).rejects.toMatchObject(code("access.forbidden"));
      await expect(other.applyMotherLinks({ expectedLinkable: 1 })).rejects.toMatchObject(code("access.forbidden"));
    }
  });
});
