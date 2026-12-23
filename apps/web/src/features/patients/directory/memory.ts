import type * as C from "@sl/contracts";

/**
 * (ADR-0073) Onde a pessoa estava na lista, para voltar da ficha ao mesmo ponto: busca, filtros, página, rolagem e
 * paciente. Fica só na memória da aba, nunca no endereço nem em armazenamento do navegador (o termo e a página são dados
 * pessoais). Some ao recarregar, ao sair e ao trocar de login; a de outro usuário ou unidade nunca é usada.
 */
export type ListPlace = { id: string; y: number };
type ListMemory = {
  owner: string;
  /** O endereço da lista (só filtros): a memória só vale para ele. */
  params: string;
  search: string;
  page?: C.PatientDirectoryPage;
  place?: ListPlace;
};
let memory: ListMemory | undefined;

const ownerOf = (session: C.SessionContext) =>
  [session.tenant.id, session.user.id, session.activeUnitId, ...session.permissions].join(" ");

/** O que está na tela agora. O ponto da lista continua valendo enquanto a busca, os filtros e a página são os mesmos. */
export function rememberList(session: C.SessionContext, seen: Pick<ListMemory, "params" | "search" | "page">) {
  // No servidor, a memória seria de todos: ela só existe no navegador.
  if (typeof window === "undefined") return;
  const owner = ownerOf(session);
  const same = memory?.owner === owner && memory.params === seen.params && memory.search === seen.search;
  memory = { ...seen, owner, place: same ? memory!.place : undefined };
}
/** De qual paciente a pessoa saiu, e em que altura da página. */
export function rememberPlace(id: string) {
  if (memory) memory.place = { id, y: window.scrollY };
}
export function recallList(session: C.SessionContext, params: string) {
  return memory?.owner === ownerOf(session) && memory.params === params ? memory : undefined;
}
export function forgetList() {
  memory = undefined;
}
/** "Pacientes", na ficha: a lista como estava, ou a inicial. O endereço leva só os filtros. */
export const listHref = (session: C.SessionContext) =>
  memory?.owner === ownerOf(session) ? `/pacientes?${memory.params}` : "/pacientes";
