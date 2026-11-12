// API fictícia de Pacientes em memória — PONTO DE PARTIDA da T-0005 (o Codex substitui este
// arquivo pela implementação completa, com as regras do M02 2.4; ver o prompt da tarefa).
// Enquanto isso, toda operação responde `internal_error`.
import type * as C from "@sl/contracts";
import type { PatientsData } from "@/features/patients/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const notImplemented = (): Promise<never> => Promise.reject(new ProblemError(problemFromCode("internal_error")));

export function createPatientsMock(session: C.SessionContext): PatientsData {
  void session;
  return {
    search: notImplemented,
    recent: notImplemented,
    duplicateCheck: notImplemented,
    create: notImplemented,
    get: notImplemented,
    update: notImplemented,
    revealIdentifiers: notImplemented,
    inactivate: notImplemented,
    reactivate: notImplemented,
    linkGuardian: notImplemented,
    updateGuardian: notImplemented,
    endGuardian: notImplemented,
    consents: notImplemented,
    recordConsent: notImplemented,
    consentTerms: notImplemented,
    draftConsentTerm: notImplemented,
    publishConsentTerm: notImplemented,
  };
}
