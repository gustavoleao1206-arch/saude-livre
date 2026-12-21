// Referência: M13, ADR-0049 §4.11.
//
// API fictícia da nota de teste na Produção Restrita (contratos 0.80.0). Nada é enviado: a chave, os números e o XML são
// inventados. Os erros com código da Sefin são os que o teste pedir em `nationalTestAnswers`.
//
// Simplificações (a API real faz mais): o XML não é o da DPS, o vencimento do A1 vem da configuração e não há auditoria.
import * as C from "@sl/contracts";
import type { FiscalData } from "@/features/fiscal/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { clone, fail, now, parse } from "@/mocks/commerce/store";
import type { FiscalIbptStore } from "@/mocks/fiscal/ibpt";

export interface FiscalNationalTestStore {
  /** Testes já enviados por CNPJ: o número da DPS de teste. */
  nationalTests: Record<string, number>;
  /** Controle de teste por CNPJ: os erros da Sefin fictícia, ou `unavailable`. Sem entrada, ela aceita. */
  nationalTestAnswers: Record<string, C.FiscalNationalTestError[] | "unavailable">;
}

export function createFiscalNationalTestMock(
  session: C.SessionContext,
  db: () => FiscalIbptStore & FiscalNationalTestStore,
): Pick<FiscalData, "sendNationalTest"> {
  return {
    sendNationalTest: async (legalEntityId) => {
      if (!session.networkPermissions.includes("fiscal.settings.manage")) fail("access.forbidden");
      const row = db().settings.find((s) => s.legalEntityId === legalEntityId) ?? fail("resource.not_found");
      if (!row.certificateConfigured || !row.certificateExpiresAt || row.certificateExpiresAt <= now())
        fail("fiscal.national_test_certificate");
      const national = row.national;
      const table = (db().ibpt[legalEntityId]?.rates ?? []).find((r) => !r.revoked);
      const errors = (
        [
          [row.municipalityCode, "municipalityCode", "Código IBGE do município"],
          [row.serviceCode, "serviceCode", "Código de tributação nacional do serviço"],
          [row.serviceDescription, "serviceDescription", "Descrição do serviço"],
          [national?.nbsCode, "national.nbsCode", "Código NBS"],
          [national?.dpsSeries, "national.dpsSeries", "Série da DPS"],
          [national?.ibsCbs.cst, "national.ibsCbs.cst", "CST do IBS e da CBS"],
          [national?.ibsCbs.classCode, "national.ibsCbs.classCode", "Classificação tributária"],
          [
            table ?? national?.approximateTaxes,
            "national.approximateTaxes",
            "Tributos aproximados: tabela do IBPT ou os percentuais digitados",
          ],
        ] as const
      ).flatMap(([value, path, message]) => (value ? [] : [{ path, message }]));
      if (errors.length > 0) throw new ProblemError(problemFromCode("fiscal.national_test_incomplete", { errors }));

      const number = (db().nationalTests[legalEntityId] ?? 0) + 1;
      db().nationalTests[legalEntityId] = number;
      const series = C.canonicalDpsSeries(national!.dpsSeries!);
      const answer = db().nationalTestAnswers[legalEntityId];
      const rejected = Array.isArray(answer) ? answer : [];
      const outcome = answer === "unavailable" ? "unavailable" : rejected.length > 0 ? "rejected" : "accepted";
      const accepted = outcome === "accepted";
      const dpsId = `DPS${row.municipalityCode}2${row.cnpj}${series.padStart(5, "0")}${String(number).padStart(15, "0")}`;
      return parse(
        C.FiscalNationalTestSchema,
        clone({
          legalEntityId,
          environment: "homologation" as const,
          outcome,
          sentAt: now(),
          dpsId,
          series,
          number: String(number),
          accessKey: accepted
            ? `${row.municipalityCode}22${row.cnpj}${String(number).padStart(13, "0")}${"0".repeat(14)}`
            : null,
          nfseNumber: accepted ? String(number) : null,
          errors:
            outcome === "unavailable"
              ? [{ code: "sem_resposta", message: "A Produção Restrita não respondeu.", detail: null }]
              : rejected,
          municipalityBlocked: outcome === "rejected" && C.fiscalMunicipalityBlocked(rejected),
          approximateSource: table ? "IBPT" : "tabela informada pelo administrador",
          dpsXml: `<DPS><infDPS Id="${dpsId}">Documento fictício, sem valor fiscal.</infDPS></DPS>`,
        }),
      );
    },
  };
}
