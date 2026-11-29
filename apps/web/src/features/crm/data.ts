// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M11 modo A, ADR-0017). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados do CRM, MODO A: a lista de contatos da recepção, por unidade, calculada na hora pelo cartão de
// vacinas, e o registro do contato. O sistema não envia nada: a Recepção liga ou escreve pelo canal autorizado e
// registra o resultado, sem texto livre.
// - "Doses compradas" (`purchased`): dose vendida na unidade, ainda a aplicar, que a pessoa já pode tomar pelo
//   calendário; vale o consentimento de lembretes (`vaccination_reminders`).
// - "Oportunidades" (`offers`): dose que a pessoa já pode tomar e ainda não comprou, com o preço da unidade; vale a
//   finalidade "Ofertas pelo histórico vacinal" (`vaccine_history_offers`). O USO espera o termo aprovado pelo
//   jurídico: sem termo publicado dessa finalidade, ninguém autoriza e a lista fica vazia (ADR-0017). Para saber se há
//   termo publicado, `features/patients/data.ts` → `consentTerms()`.
// - Depois de um contato que alcançou a pessoa (vai vir, comprou, sem interesse), ela sai das duas listas por 30 dias
//   (`CRM_CONTACT_COOLDOWN_DAYS`); "não quer mais receber" revoga a finalidade da lista inteira, na hora.
//
// Permissões: ver a lista e o histórico `crm.read`; registrar o contato `crm.contact` (Recepção e Gerente, na unidade).
// Nada de CPF; a leitura é auditada (sem nomes).
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros como `ProblemError`), `X-Unit-Id`
// da unidade ativa e `Idempotency-Key` nova a cada registro. Nos testes de componente, o mock `@/mocks/crm/data`
// (a criar na T-0026) substitui este módulo.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface CrmData {
  /**
   * `GET /crm/contact-list?unitId&list[&group]&cursor&limit` (`crm.read`): a lista do dia na unidade (`evaluatedOn`),
   * por data de quando a dose vale e nome. Cada linha: a pessoa (nome e idade), quem atende, os canais autorizados
   * com os contatos, as doses (linha do cartão, dose e desde quando; nas oportunidades, os preços) e o último contato.
   */
  contactList(query: C.CrmContactListQuery): Promise<C.CrmContactListPage>;
  /**
   * `POST /crm/contacts` → 201 (`crm.contact`): o resultado do contato, sem texto livre. A API confere de novo se a
   * pessoa ainda está na lista (`crm.not_in_list`, 409) e se o canal está autorizado (`crm.channel_not_allowed`).
   */
  registerContact(input: C.CrmContactCreateRequest): Promise<C.CrmContact>;
  /** `GET /crm/contacts?unitId[&personId]&cursor&limit` (`crm.read`): o histórico de contatos da unidade, do mais novo. */
  history(query: C.CrmContactHistoryQuery): Promise<C.CrmContactPage>;
  /**
   * (0.23.0) `POST /crm/contacts/:id/void` (`crm.contact`): anula o registro com o motivo de
   * `CRM_CONTACT_VOID_REASONS`. O autor nas primeiras 24 horas; depois, ou de outra pessoa, só com `crm.void`
   * (`crm.void_not_allowed`, 403). Fica no histórico (`voided`); a revogação gravada junto não volta.
   */
  voidContact(id: string, input: C.CrmContactVoidRequest): Promise<C.CrmContact>;
}

export function createCrmData(session: C.SessionContext): CrmData {
  const header = unitHeaders(session);
  return {
    contactList: async (query) =>
      parseData(
        C.CrmContactListPageSchema,
        await browserApi.GET("/api/v1/crm/contact-list", {
          params: { query: queryOf(C.CrmContactListQuerySchema, query), header },
        }),
      ),
    registerContact: async (input) =>
      parseData(
        C.CrmContactSchema,
        await browserApi.POST("/api/v1/crm/contacts", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.CrmContactCreateRequestSchema, input),
        }),
      ),
    history: async (query) =>
      parseData(
        C.CrmContactPageSchema,
        await browserApi.GET("/api/v1/crm/contacts", {
          params: { query: queryOf(C.CrmContactHistoryQuerySchema, query), header },
        }),
      ),
    voidContact: async (id, input) =>
      parseData(
        C.CrmContactSchema,
        await browserApi.POST("/api/v1/crm/contacts/{id}/void", {
          params: { path: { id: pathId(id) }, header },
          body: parseInput(C.CrmContactVoidRequestSchema, input),
        }),
      ),
  };
}
