// API fictícia de cadeia de frio em memória — PONTO DE PARTIDA da T-0009 (o Codex substitui este arquivo pela
// implementação completa, com as regras do M04 2.4; ver o prompt da tarefa).
// Enquanto isso, toda operação responde `internal_error`.
import type * as C from "@sl/contracts";
import type { ColdChainData } from "@/features/stock/cold-chain-data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const notImplemented = (): Promise<never> => Promise.reject(new ProblemError(problemFromCode("internal_error")));

export function createColdChainMock(session: C.SessionContext): ColdChainData {
  void session;
  return {
    equipments: notImplemented,
    createEquipment: notImplemented,
    updateEquipment: notImplemented,
    deactivateEquipment: notImplemented,
    reactivateEquipment: notImplemented,
    readings: notImplemented,
    recordReading: notImplemented,
    correctReading: notImplemented,
  };
}
