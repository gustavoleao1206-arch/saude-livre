// A rede fictícia da tela da matriz (ADR-0075): uma matriz e uma filial, com nomes, CNPJ, CNES, lotes e identificadores
// inventados. Existe à parte porque, na rede de demonstração, os nomes de unidade confundiriam quem lê uma captura.
import * as C from "@sl/contracts";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { seedOfficialRecords, type SendStore } from "./data";

export const MATRIX_SCENARIOS = ["bloqueada", "movimento", "homologacao"] as const;
export type MatrixScenario = (typeof MATRIX_SCENARIOS)[number];
const MATRIX_CNPJ = "11222333000181";
const BRANCH_CNPJ = "11222333000262";

/** A sessão da rede fictícia: a primeira unidade é a matriz; a segunda, a filial. Quem é gerente só tem a matriz. */
export function getMatrixSession(profile: MockProfile = "admin"): C.SessionContext {
  const base = getMockSession(profile);
  const names = ["Clínica Exemplo Centro", "Clínica Exemplo Praia"];
  const units = base.units.slice(0, 2).map((u, i) => ({
    ...u,
    name: names[i]!,
    code: `EX-0${String(i + 1)}`,
    legalEntityId: `30000000-0000-4000-8000-00000000000${String(i + 1)}`,
    legalEntityCnpj: i ? BRANCH_CNPJ : MATRIX_CNPJ,
    legalEntityName: `Clínica Exemplo · CNPJ fictício 0${String(i + 1)}`,
  }));
  return { ...base, tenant: { ...base.tenant, name: "Rede Exemplo" }, units };
}

type Check = C.OfficialRecordCheck;

/** As mensagens são as mesmas da API: a tela mostra o motivo que veio do servidor. */
function checks(scenario: MatrixScenario, matrix: boolean): Check[] {
  const blocked = scenario === "bloqueada";
  const environment: Record<MatrixScenario, [Check["status"], string]> = {
    bloqueada: ["pending", "O envio oficial ainda não foi liberado no servidor."],
    movimento: ["ok", "Produção: os registros têm valor oficial."],
    homologacao: ["warning", "Homologação: os registros são de teste, sem valor oficial."],
  };
  const missing = C.OFFICIAL_RECORD_CHANNEL_MESSAGES;
  const list: [Check["key"], string, Check["status"], string][] = matrix
    ? [
        ["cnes", "CNES da unidade", "ok", "CNES 0000001."],
        blocked
          ? ["credential", "Credencial da RNDS", "pending", missing.not_configured.message]
          : ["credential", "Credencial da RNDS", "ok", "Cadastrada para o CNES desta unidade."],
        ["certificate", "Certificado digital", "ok", "O A1 do CNPJ da unidade está válido."],
        ["environment", "Ambiente", ...environment[scenario]],
        blocked
          ? ["connection", "Conexão", "pending", "Ainda não testada com esta credencial."]
          : ["connection", "Conexão", "ok", "A RNDS aceitou a credencial."],
        blocked
          ? ["professionals", "CNS de quem aplica", "ok", "Todos com CNS."]
          : [
              "professionals",
              "CNS de quem aplica",
              "warning",
              "Falta o CNS de 1 profissional que aplicou nos últimos 90 dias.",
            ],
        blocked
          ? [
              "vaccines",
              "Códigos oficiais",
              "pending",
              "7 apresentações em estoque estão sem o código oficial da vacina ou do fabricante.",
            ]
          : ["vaccines", "Códigos oficiais", "ok", "Todas as apresentações em estoque têm código."],
        blocked
          ? ["queue", "Fila de envio", "ok", "Nenhuma dose parada."]
          : ["queue", "Fila de envio", "warning", "7 doses exigem ação. 2 doses anteriores ao início para conferir."],
      ]
    : [
        ["cnes", "CNES da unidade", "pending", missing.cnes_missing.message],
        ["credential", "Credencial da RNDS", "pending", missing.not_configured.message],
        ["certificate", "Certificado digital", "pending", missing.certificate_missing.message],
        ["environment", "Ambiente", ...environment[scenario]],
        ["connection", "Conexão", "pending", "Ainda não testada com esta credencial."],
      ];
  return list.map(([key, label, status, message]) => ({ key, label, status, message }));
}

/**
 * Três momentos da operação: bloqueada e sem doses, com movimento em produção e no ambiente de testes. A pendência da filial
 * existe de propósito: a tela da matriz não pode mostrá-la.
 */
export function seedMatrix(scenario: MatrixScenario): SendStore {
  const { units } = getMatrixSession("admin");
  const store = seedOfficialRecords(units);
  const environment = { bloqueada: null, movimento: "production", homologacao: "homologation" } as const;
  store.environment = environment[scenario];
  store.provider = scenario === "bloqueada" ? "disabled" : "fhir";
  store.settings = store.settings.map((s, i) => {
    const matrix = i === 0;
    const blocked = matrix && scenario === "bloqueada";
    return C.OfficialRecordUnitSettingsSchema.parse({
      ...s,
      channel: scenario === "bloqueada" ? "disabled" : s.channel,
      credential: blocked ? null : s.credential,
      connection: blocked ? null : s.connection,
      checks: checks(scenario, matrix),
      readyToEnable: matrix && !blocked,
    });
  });
  if (scenario === "bloqueada") store.rows = [];
  if (scenario === "movimento")
    // Em produção, o aceite é o oficial: a situação, o identificador e o histórico dizem isso.
    for (const row of store.rows) {
      const { detail } = row;
      const official = detail.item.state === "homologated";
      const said = (text: string) => text.replace(" em homologação", "").replaceAll("HMG-", "EXEMPLO-");
      row.detail = C.OfficialRecordDetailSchema.parse({
        ...detail,
        item: official ? { ...detail.item, state: "confirmed", group: "confirmed" } : detail.item,
        environment: "production",
        externalId: detail.externalId && said(detail.externalId),
        events: detail.events.map((e) => ({ ...e, title: said(e.title) })),
        versions: detail.versions.map((v) => ({
          ...v,
          environment: "production",
          externalId: said(v.externalId),
          replacesExternalId: v.replacesExternalId && said(v.replacesExternalId),
        })),
      });
    }
  return store;
}
