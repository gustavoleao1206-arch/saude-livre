// API fictícia de catálogo de vacinas em memória — PONTO DE PARTIDA da T-0008 (o Codex substitui este arquivo pela
// implementação completa, com as regras do M03/M04 2.4; ver o prompt da tarefa).
// Enquanto isso, toda operação responde `internal_error`.
import type * as C from "@sl/contracts";
import type { CatalogData } from "@/features/catalog/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const notImplemented = (): Promise<never> => Promise.reject(new ProblemError(problemFromCode("internal_error")));

export function createCatalogMock(session: C.SessionContext): CatalogData {
  void session;
  return {
    listVaccines: notImplemented,
    getVaccine: notImplemented,
    createVaccine: notImplemented,
    updateVaccine: notImplemented,
    deactivateVaccine: notImplemented,
    reactivateVaccine: notImplemented,
    listProducts: notImplemented,
    getProduct: notImplemented,
    createProduct: notImplemented,
    updateProduct: notImplemented,
    deactivateProduct: notImplemented,
    reactivateProduct: notImplemented,
  };
}
