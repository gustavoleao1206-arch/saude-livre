// Pessoas FICTÍCIAS a mais para a lista de Pacientes (ADR-0073): homônimos, irmãos com o mesmo responsável, bebê, nomes
// longos, cadastro sem CPF e gente bastante para passar de uma página. Entram pela API fictícia, na sessão do navegador,
// com as mesmas regras do cadastro. Os nomes são inventados ("Exemplo", "Modelo") e os CPFs são calculados aqui.
import { randomUUID } from "node:crypto";
import { expect, type BrowserContext } from "@playwright/test";
import * as C from "@sl/contracts";
import { generatedCpf, patientId } from "../../src/mocks/patients/store";
import { WEB_ORIGIN } from "./env";

const ANA = patientId(1);
const iso = (date: Date) => date.toISOString().slice(0, 10);
/** Data de nascimento de quem tem hoje `months` meses completos (com folga de alguns dias). */
export function bornMonthsAgo(months: number): string {
  const date = new Date();
  // O dia 28 existe em todo mês; três dias antes, o mês já está completo em qualquer fuso.
  date.setUTCDate(Math.min(date.getUTCDate(), 28));
  date.setUTCMonth(date.getUTCMonth() - months);
  date.setUTCDate(date.getUTCDate() - 3);
  return iso(date);
}
const child = (fullName: string, birthDate: string, rest: Partial<C.PatientCreateRequest> = {}) =>
  ({
    fullName,
    birthDate,
    sex: "female",
    cpfPending: true,
    guardians: [{ guardianId: ANA, relationship: "mother", isLegal: true, isFinancial: true }],
    ...rest,
  }) satisfies C.PatientCreateRequest;
const adult = (n: number, fullName: string, birthDate: string, rest: Partial<C.PatientCreateRequest> = {}) =>
  ({
    fullName,
    birthDate,
    sex: "male",
    cpf: generatedCpf(n),
    phones: [{ number: `8298000${String(n).padStart(4, "0")}`, whatsapp: true }],
    ...rest,
  }) satisfies C.PatientCreateRequest;

/** Duas pessoas com o mesmo nome e nascimentos diferentes. */
export const HOMONYM = "Antônio Carlos Exemplo da Silva";
export const HOMONYM_BIRTHS = ["1958-03-12", "1987-11-02"] as const;
/** Os irmãos novos, filhos da Ana (mãe também de Clara e Davi). */
export const BABY = "Alice Família Exemplo";
export const SIBLING = "André Família Exemplo";
export const LONG_NAME = "Ana Beatriz Fernanda Aparecida Modelo Exemplo de Albuquerque Cavalcanti Vasconcelos Filha";

export const LIST_PEOPLE: C.PatientCreateRequest[] = [
  adult(501, HOMONYM, HOMONYM_BIRTHS[0]),
  adult(502, HOMONYM, HOMONYM_BIRTHS[1]),
  adult(503, LONG_NAME, "1974-06-30", { sex: "female" }),
  child(BABY, bornMonthsAgo(4)),
  child(SIBLING, bornMonthsAgo(40), { sex: "male" }),
  ...Array.from({ length: 24 }, (_, i) =>
    adult(
      520 + i,
      `${["Amanda", "Beatriz", "Cecília", "Diego", "Elisa", "Fábio"][i % 6]!} ${["Fictícia", "Modelo", "Teste", "Amostra"][Math.floor(i / 6)]!} Exemplo`,
      `${String(1950 + i * 2)}-0${String((i % 9) + 1)}-15`,
      { sex: i % 2 ? "male" : "female" },
    ),
  ),
];

export async function registerListPeople(context: BrowserContext, people = LIST_PEOPLE): Promise<string[]> {
  const ids: string[] = [];
  for (const person of people) {
    const send = (data: object) =>
      context.request.post("/api/v1/patients", {
        headers: { [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE, Origin: WEB_ORIGIN, "Idempotency-Key": randomUUID() },
        data,
      });
    const response = await send(person);
    expect(response.status(), `cadastro de ${person.fullName}`).toBe(201);
    ids.push(((await response.json()) as { id: string }).id);
  }
  return ids;
}
