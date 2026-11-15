// API fictícia de empresas clientes e contratos em memória — PONTO DE PARTIDA da T-0014 (o Codex substitui
// este arquivo pela implementação completa, com as regras da Etapa 4b; ver o prompt da tarefa).
// Enquanto isso, toda operação responde `internal_error`.
import type * as C from "@sl/contracts";
import type { CompaniesData } from "@/features/companies/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const notImplemented = (): Promise<never> => Promise.reject(new ProblemError(problemFromCode("internal_error")));

export function createCompaniesMock(session: C.SessionContext): CompaniesData {
  void session;
  return {
    companies: notImplemented,
    company: notImplemented,
    createCompany: notImplemented,
    updateCompany: notImplemented,
    deactivateCompany: notImplemented,
    reactivateCompany: notImplemented,
    contracts: notImplemented,
    contract: notImplemented,
    createContract: notImplemented,
    updateContract: notImplemented,
    activateContract: notImplemented,
    endContract: notImplemented,
    cancelContract: notImplemented,
  };
}
