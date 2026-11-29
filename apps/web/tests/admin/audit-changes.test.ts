import { describe, expect, it } from "vitest";
import { AUDIT_ACTION_LABELS, problemCodeInfo } from "@sl/contracts";
import { describeChanges } from "@/features/admin/audit-changes";

// Formatos reais gravados pela API (campos permitidos por ação em apps/api/src/core/audit/masking.ts).
describe("detalhes da auditoria em português", () => {
  it("motivo e forma de acesso com rótulos, sem o código técnico em inglês", () => {
    expect(describeChanges({ reason: "account_locked" })).toEqual([
      { label: "Motivo", value: "Acesso bloqueado por excesso de tentativas" },
    ]);
    expect(describeChanges({ via: "mfa_enrollment" })).toEqual([
      { label: "Forma de acesso", value: "Cadastro do MFA" },
    ]);
    expect(describeChanges({ reason: "invalid_credentials", failedAttempts: 3 })).toEqual([
      { label: "Motivo", value: "E-mail ou senha incorretos" },
      { label: "Tentativas com falha", value: "3" },
    ]);
  });

  it("campos da revisão final de segurança (bloqueio por origem, MFA pendente, prazos) com rótulos", () => {
    expect(describeChanges({ reason: "account_locked", scope: "ip" })).toEqual([
      { label: "Motivo", value: "Acesso bloqueado por excesso de tentativas" },
      { label: "Abrangência", value: "Endereço IP de origem" },
    ]);
    expect(describeChanges({ lockedMinutes: 15, scope: "device", failedAttempts: 10 })).toEqual([
      { label: "Bloqueio (minutos)", value: "15" },
      { label: "Abrangência", value: "Dispositivo confiável" },
      { label: "Tentativas com falha", value: "10" },
    ]);
    expect(describeChanges({ pendingStep: "mfa_required" })).toEqual([
      { label: "Passo pendente", value: "Código do MFA" },
    ]);
    expect(describeChanges({ ipLocked: true })).toEqual([{ label: "Endereço IP bloqueado no momento", value: "Sim" }]);
    expect(describeChanges({ reason: "too_many_attempts" })).toEqual([
      { label: "Motivo", value: "Excesso de senhas atuais erradas (sessão encerrada)" },
    ]);
    expect(describeChanges({ sessionsShortened: 2 })).toEqual([{ label: "Sessões abertas encurtadas", value: "2" }]);
  });

  it("papel alterado: before/after vazios somem e as permissões aparecem pela descrição", () => {
    expect(
      describeChanges({ before: {}, after: {}, permissionsAdded: ["reports.read"], permissionsRemoved: [] }),
    ).toEqual([{ label: "Permissões incluídas", value: "Consultar relatórios" }]);
    expect(describeChanges({ before: {}, after: {} })).toEqual([]);
    expect(describeChanges(null)).toEqual([]);
  });

  it("alteração de cadastro vira 'antes → depois' por campo", () => {
    expect(
      describeChanges({
        before: { name: "Ana", unitCode: "MCZ-01" },
        after: { name: "Ana Souza", unitCode: "MCZ-02" },
      }),
    ).toEqual([
      { label: "Nome", value: "Ana → Ana Souza" },
      { label: "Código da unidade", value: "MCZ-01 → MCZ-02" },
    ]);
    // Recuperação de acesso: situação aninhada com antes/depois.
    expect(describeChanges({ origin: "admin:recover", status: { before: "disabled", after: "active" } })).toEqual([
      { label: "Origem", value: "Comando de recuperação de acesso (admin:recover)" },
      { label: "Situação", value: "Desativado → Ativo" },
    ]);
  });

  it("acesso negado: código do catálogo, regra e unidade pelo nome", () => {
    const units = [{ id: "20000000-0000-4000-8000-000000000001", name: "Ponta Verde" }];
    expect(
      describeChanges(
        {
          reason: "access.cannot_manage_target",
          route: "PATCH /users/:id",
          rule: "network_target",
          unitId: units[0]!.id,
        },
        { units },
      ),
    ).toEqual([
      { label: "Motivo", value: problemCodeInfo("access.cannot_manage_target").message },
      { label: "Rota", value: "PATCH /users/:id" },
      { label: "Regra", value: "Usuário com vínculo de rede" },
      { label: "Unidade", value: "Ponta Verde" },
    ]);
  });

  it("vínculos, sim/não, campos ocultos e chaves desconhecidas", () => {
    expect(
      describeChanges({
        added: [{ roleId: "x", roleName: "Recepção", unitId: "y", unitName: "Ponta Verde" }],
        removed: [{ roleId: "z", roleName: "Auditor", unitId: null, unitName: null }],
        hadMfa: true,
        temporaryPassword: "[oculto]",
        novidade: "valor",
      }),
    ).toEqual([
      { label: "Vínculos incluídos", value: "Recepção (Ponta Verde)" },
      { label: "Vínculos removidos", value: "Auditor (rede inteira)" },
      { label: "Tinha MFA cadastrado", value: "Sim" },
      { label: "temporaryPassword", value: "(oculto)" },
      { label: "novidade", value: "valor" },
    ]);
  });
});
it("traduz as linhas adicionais da vacina na auditoria", () => {
  expect(describeChanges({ alsoCovers: { before: ["varicella"], after: ["hepatitis_b"] } })).toEqual([
    { label: "Também conta para", value: "Varicela → Hepatite B" },
  ]);
});

it("rotula os campos fiscais e usa os rótulos de ações do contrato", () => {
  expect(
    describeChanges({
      enabled: true,
      taxRegime: "lucro_real",
      municipalityCode: "2704302",
      serviceCode: "040101",
      issRate: "2.00",
      cbsRate: "0.90",
      ibsRate: "0.10",
      amount: "100.00",
    }).map((r) => r.label),
  ).toEqual([
    "Emissão automática ligada",
    "Regime tributário",
    "Código IBGE do município",
    "Código de tributação nacional do serviço",
    "ISS (%)",
    "CBS (%)",
    "IBS (%)",
    "Valor",
  ]);
  expect(describeChanges({ taxRegime: "lucro_real" })[0]?.value).toBe("Lucro Real");
  expect(describeChanges({ action: "fiscal.settings_updated" })[0]?.value).toBe(
    AUDIT_ACTION_LABELS["fiscal.settings_updated"],
  );
  expect(describeChanges({ action: "fiscal.document_queued" })[0]?.value).toBe(
    AUDIT_ACTION_LABELS["fiscal.document_queued"],
  );
});

it("traduz os campos do CRM preservando os resultados de agendamentos", () => {
  expect(describeChanges({ list: "purchased", results: 3 })).toEqual([
    { label: "Lista", value: "Doses compradas" },
    { label: "Resultados", value: "3" },
  ]);
  expect(
    describeChanges({ list: "offers", channel: "phone_call", outcome: "opted_out", consentRevoked: true }),
  ).toEqual([
    { label: "Lista", value: "Oportunidades" },
    { label: "Canal", value: "Ligação" },
    { label: "Resultado do contato", value: "Não quer mais receber" },
    { label: "Autorização retirada", value: "Sim" },
  ]);
  expect(describeChanges({ outcome: "opted_out" })).toEqual([
    { label: "Resultado do contato", value: "Não quer mais mensagens" },
  ]);
});
