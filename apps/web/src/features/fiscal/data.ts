// Referência: M13, ADR-0015.
//
// Fachada de dados do FISCAL: a configuração de cada CNPJ (com o emissor nacional, ADR-0020), o certificado A1 e as
// NFS-e. A nota nasce na fila quando a venda fica paga; a API a emite pelo emissor nacional do CNPJ (Produção Restrita
// ou produção) ou, sem ele, pelo emissor padrão (simulado fora de produção, "sem valor fiscal").
//
// Permissões: ler `fiscal.read` (unidade, sensível); pôr na fila, reenviar e cancelar `fiscal.write` (unidade,
// sensível); configurar `fiscal.settings.manage` (rede, sensível); exportar para o contador `fiscal.export` (rede,
// sensível; ADR-0032).
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros como `ProblemError`),
// `X-Unit-Id` da unidade ativa e `Idempotency-Key` nova a cada ação. Nos testes de componente, o mock
// `@/mocks/fiscal/data` (a criar na T-0024) substitui este módulo.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";
import { uploadNfe } from "./nfe-upload";

/** Arquivo baixado da nota (XML ou DANFSe): o conteúdo e o nome que a API deu (só o número da nota). */
export interface FiscalFile {
  readonly fileName: string;
  readonly blob: Blob;
}

const FILE_NAME = /filename="([^"]+)"/;

/** Salva no navegador o arquivo baixado da nota, com o nome que a API deu. */
export function saveFiscalFile(file: FiscalFile): void {
  const url = URL.createObjectURL(file.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.fileName;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  // Revogar na hora pode cancelar o download no Safari e no Firefox: espera o navegador começar (como no cadastro).
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * As notas emitidas e recebidas de cada CNPJ, buscadas no Ambiente Nacional (0.62.0, ADR-0050). A nota é do CNPJ, não da
 * unidade: tudo exige vínculo de REDE (`session.networkPermissions`). Só leitura: nada é emitido nem cancelado.
 */
export interface FiscalDistributionData {
  /** `GET /fiscal/distribution` (`fiscal.read`, rede): a situação da busca e as contagens de cada CNPJ. */
  distribution(): Promise<C.FiscalDistributionSyncList>;
  /**
   * `PUT /fiscal/distribution/:legalEntityId` (`fiscal.settings.manage`, rede): liga ou desliga, com a `version` da
   * situação (0 na primeira vez). Recusas: `fiscal.distribution_certificate_required` e `resource.version_conflict`.
   */
  updateDistribution(
    legalEntityId: string,
    input: C.FiscalDistributionUpdateRequest,
  ): Promise<C.FiscalDistributionSync>;
  /**
   * `POST /fiscal/distribution/:legalEntityId/run` (`fiscal.read`, rede) → 202: marca a busca para já. Ela roda em
   * segundo plano (a situação vira `running`). Recusa: `fiscal.distribution_disabled`.
   */
  requestDistribution(legalEntityId: string): Promise<C.FiscalDistributionSync>;
  /** `GET /fiscal/distribution/notes` (`fiscal.read`, rede; cursor), da mais recente para a mais antiga. */
  distributionNotes(query: C.FiscalDistributionNoteListQuery): Promise<C.FiscalDistributionNotePage>;
  /** `GET /fiscal/distribution/summary` (`fiscal.read`, rede): os totais do período (canceladas fora da soma). */
  distributionSummary(query: C.FiscalDistributionSummaryQuery): Promise<C.FiscalDistributionSummary>;
  /** `GET /fiscal/distribution/notes/:id` (`fiscal.read`, rede): a nota com os eventos. */
  distributionNote(id: string): Promise<C.FiscalDistributionNoteDetail>;
  /**
   * `POST /fiscal/distribution/notes/:id/payable` (`finance.write`, rede; `Idempotency-Key`) → 201: a nota recebida vira
   * conta a pagar a conferir. Recusas: `fiscal.note_payable_exists` e `fiscal.note_not_payable`.
   */
  createDistributionPayable(id: string): Promise<C.FiscalDistributionNoteDetail>;
  /** `GET /fiscal/distribution/notes/:id/xml` (`fiscal.read`, rede): o XML. Auditado. Salve com `saveFiscalFile`. */
  downloadDistributionXml(id: string): Promise<FiscalFile>;
}

/** As notas de entrada em XML (0.68.0, ADR-0054): as NF-e que chegam aos CNPJs que o usuário acompanha. */
export interface NfeDocumentsData {
  /** `GET /fiscal/nfe-documents` (`fiscal.read`; cursor), da emissão mais recente para a mais antiga. */
  nfeDocuments(query: C.NfeDocumentListQuery): Promise<C.NfeDocumentPage>;
  /** `GET /fiscal/nfe-documents/pending` (`fiscal.read`): recebimentos sem o XML e transferências a ajustar. */
  nfePending(query?: C.NfeDocumentPendingQuery): Promise<C.NfeDocumentPending>;
  /** `GET /fiscal/nfe-documents/:id` (`fiscal.read`): os itens, os lotes e os impostos de cada item. */
  nfeDocument(id: string): Promise<C.NfeDocumentDetail>;
  /**
   * `POST /fiscal/nfe-documents?unitId=`: guarda o XML pela unidade escolhida. `created: false` = já estava guardada.
   * Recusas: `fiscal.nfe_file_invalid`, `fiscal.nfe_not_authorized`, `fiscal.nfe_other_recipient` e
   * `fiscal.nfe_key_conflict`.
   */
  storeNfe(unitId: string, file: File): Promise<C.NfeDocumentStored>;
  /**
   * `POST /fiscal/nfe-documents/:id/payable` (`finance.write` na unidade da nota; `Idempotency-Key`) → 201: uma conta a
   * conferir por duplicata, ou uma pelo total. Recusas: `fiscal.note_payable_exists` e `fiscal.note_not_payable`.
   */
  createNfePayables(id: string): Promise<C.NfeDocumentDetail>;
  /** `GET /fiscal/nfe-documents/:id/xml` (`fiscal.read`): o arquivo enviado. Auditado. Salve com `saveFiscalFile`. */
  downloadNfeXml(id: string): Promise<FiscalFile>;
}

/** Créditos de CBS e IBS das compras (0.73.0, ADR-0054 §14): a nota traz a sugestão, e o Financeiro decide. */
export interface FiscalCreditsData {
  /** `GET /fiscal/credits` (`fiscal.read`; cursor), da nota mais recente para a mais antiga. */
  credits(query: C.FiscalCreditListQuery): Promise<C.FiscalCreditPage>;
  /** `GET /fiscal/credits/summary` (`fiscal.read`): os totais e o que espera decisão. */
  creditSummary(query: C.FiscalCreditSummaryQuery): Promise<C.FiscalCreditSummary>;
  /** `GET /fiscal/credits/:id` (`fiscal.read`): o crédito com o histórico. */
  credit(id: string): Promise<C.FiscalCreditDetail>;
  /**
   * `POST /fiscal/credits/confirm` (`finance.write`; `Idempotency-Key`): os sugeridos da lista, pelo valor destacado. Ou
   * todos, ou nenhum. Recusa: `resource.version_conflict`.
   */
  confirmCredits(input: C.FiscalCreditBatchRequest): Promise<C.FiscalCreditBatchResult>;
  /** `POST /fiscal/credits/:id/confirm` (`finance.write`): até o destacado. Recusa: `fiscal.credit_state`. */
  confirmCredit(id: string, input: C.FiscalCreditConfirmRequest): Promise<C.FiscalCreditDetail>;
  /** `POST /fiscal/credits/:id/refuse` (`finance.write`). */
  refuseCredit(id: string, input: C.FiscalCreditRefuseRequest): Promise<C.FiscalCreditDetail>;
  /** `POST /fiscal/credits/:id/reverse` (`finance.write`): até o saldo confirmado. */
  reverseCredit(id: string, input: C.FiscalCreditReverseRequest): Promise<C.FiscalCreditDetail>;
  /** `GET /fiscal/credits/losses` (`fiscal.read`): perdas de insumo com crédito confirmado, sem decisão. */
  creditLosses(query?: C.FiscalCreditLossQuery): Promise<C.FiscalCreditLossList>;
  /**
   * `POST /fiscal/credits/losses/:source/:id/review` (`finance.write`): estorna o proposto, ou mantém com o motivo. Uma
   * vez por perda. Recusa: `fiscal.credit_loss_changed`.
   */
  reviewCreditLoss(
    source: C.FiscalCreditLossSource,
    id: string,
    input: C.FiscalCreditLossReviewRequest,
  ): Promise<C.FiscalCreditLossList>;
}

/** CBS e IBS do que o cliente paga antes da dose (0.74.0, ADR-0055 §3). Só leitura. */
export interface FiscalAdvanceTaxesData {
  /** `GET /fiscal/advance-taxes` (`fiscal.read`): o mês de cada CNPJ. */
  advanceTaxes(query: C.FiscalAdvanceTaxQuery): Promise<C.FiscalAdvanceTaxSummary>;
  /** `GET /fiscal/advance-taxes/sales` (`fiscal.read`; cursor): as vendas com movimento no mês, da mais nova. */
  advanceTaxSales(query: C.FiscalAdvanceTaxSaleQuery): Promise<C.FiscalAdvanceTaxSalePage>;
}

/**
 * Apuração mensal de CBS e IBS por empresa (0.76.0, ADR-0057 §2). Tudo é da rede: ler `fiscal.assessment.read`, mudar
 * `fiscal.assessment.manage`. Toda mudança devolve a apuração do mês já atualizada.
 */
export interface FiscalAssessmentsData {
  /** `GET /fiscal/assessments`: sem mês, o primeiro ainda aberto (em 2026, o mês corrente). */
  assessment(query: C.FiscalAssessmentQuery): Promise<C.FiscalAssessment>;
  /** `POST /fiscal/assessments/closings`. Recusas: `fiscal.assessment_blocked` e `fiscal.assessment_changed`. */
  closeAssessment(input: C.AssessmentCloseRequest): Promise<C.FiscalAssessment>;
  /** `POST …/closings/:id/reopen`. Recusas: `fiscal.assessment_not_last` e `fiscal.assessment_title_partial`. */
  reopenAssessment(id: string, input: C.AssessmentReopenRequest): Promise<C.FiscalAssessment>;
  /** `POST …/adjustments`: só em mês aberto, desde 2027. Recusa: `fiscal.assessment_month_closed`. */
  adjustAssessment(input: C.AssessmentAdjustmentCreateRequest): Promise<C.FiscalAssessment>;
  revokeAssessmentAdjustment(id: string, input: C.AssessmentAdjustmentRevokeRequest): Promise<C.FiscalAssessment>;
  /** `PUT …/official`: o que a Receita mostrou. Vale o último informado. */
  informOfficialAssessment(input: C.AssessmentOfficialUpdateRequest): Promise<C.FiscalAssessment>;
  /** `GET …/split`: só comparação, com a vacina à parte e alíquota zero. */
  assessmentSplit(query: C.AssessmentSplitQuery): Promise<C.AssessmentSplit>;
}

/** Retenções na fonte do mês, pela data do pagamento (0.76.0, ADR-0057 §6). */
export interface FiscalWithholdingsData {
  /** `GET /fiscal/withholdings` (`fiscal.read`, nas unidades da pessoa). */
  withholdings(query: C.FiscalWithholdingQuery): Promise<C.FiscalWithholdingReport>;
  /** `GET /fiscal/withholdings/export` (`fiscal.export`, rede). Auditado e com limite por hora. */
  downloadWithholdings(query: C.FiscalWithholdingExportQuery): Promise<FiscalFile>;
}

export interface FiscalData
  extends
    FiscalDistributionData,
    NfeDocumentsData,
    FiscalCreditsData,
    FiscalAdvanceTaxesData,
    FiscalAssessmentsData,
    FiscalWithholdingsData {
  /** `GET /fiscal/settings` (`fiscal.settings.manage`, rede): todos os CNPJs, com a configuração. */
  settings(): Promise<C.FiscalSettingsList>;
  /** `PUT /fiscal/settings/:legalEntityId`: `version` 0 cria; depois, a versão atual. */
  updateSettings(legalEntityId: string, input: C.FiscalSettingsUpdateRequest): Promise<C.FiscalSettings>;
  /** `GET /fiscal/documents` (cursor; `unitId` obrigatório; filtros `status` e `saleId`). */
  documents(query: C.FiscalDocumentListQuery): Promise<C.FiscalDocumentPage>;
  /**
   * `GET /fiscal/sales/:saleId/notes` (`fiscal.read` na unidade da venda; 0.74.0, ADR-0055 §4): as notas que a venda
   * deveria ter (a da venda e, com a nota por dose, as das doses aplicadas) e as que tem.
   */
  saleNotes(saleId: string): Promise<C.FiscalSaleNotes>;
  /** `GET /fiscal/documents/:id`. */
  document(id: string): Promise<C.FiscalDocument>;
  /** `POST /fiscal/documents` → 201: nota de uma venda paga sem nota válida (antiga ou substituição). */
  enqueue(input: C.FiscalDocumentCreateRequest): Promise<C.FiscalDocument>;
  /** `POST /fiscal/documents/:id/retry`: a rejeitada volta para a fila com a configuração atual. */
  retry(id: string, channelReviewed?: boolean): Promise<C.FiscalDocument>;
  /**
   * `POST /fiscal/documents/:id/cancel`: a autorizada, com motivo de 15 a 255 caracteres e o código da justificativa
   * (`reasonCode`). No emissor nacional a Sefin pode recusar (`fiscal.cancel_rejected`, motivo no `detail`).
   */
  cancel(id: string, input: C.FiscalDocumentCancelRequest): Promise<C.FiscalDocument>;
  /** `GET /fiscal/settings/:legalEntityId/certificate` (`fiscal.settings.manage`, rede): o A1 em uso, só metadados. */
  certificate(legalEntityId: string): Promise<C.FiscalCertificateState>;
  /**
   * `POST` (`Idempotency-Key`) → 201: envia o `.pfx` em Base64 e a senha; troca o certificado em uso. O sistema guarda
   * os dois cifrados e nunca os devolve. Recusas: `fiscal.certificate_invalid`, `_expired`, `_without_cnpj` e
   * `_cnpj_mismatch`.
   */
  uploadCertificate(legalEntityId: string, input: C.FiscalCertificateUploadRequest): Promise<C.FiscalCertificateState>;
  /** `DELETE` → 200: encerra o certificado em uso (fica no histórico como removido). */
  removeCertificate(legalEntityId: string): Promise<C.FiscalCertificateState>;
  /**
   * `GET /fiscal/documents/:id/xml` (`fiscal.read`): o XML autorizado da NFS-e do emissor nacional (guardado cifrado
   * na API). Auditado. Recusas: `fiscal.document_without_xml` (nota sem XML) e `fiscal.provider_unavailable` (Sefin
   * fora do ar ou sem certificado).
   */
  downloadXml(id: string): Promise<FiscalFile>;
  /**
   * `GET /fiscal/documents/:id/danfse` (`fiscal.read`): o PDF do DANFSe, pedido ao ADN na hora. Auditado. Recusas:
   * `fiscal.document_without_xml` (o ADN ainda não tem a nota) e `fiscal.provider_unavailable` (ADN fora do ar).
   */
  downloadDanfse(id: string): Promise<FiscalFile>;
  /**
   * `GET /fiscal/accounting-export/options` (`fiscal.export`, rede): os CNPJs da rede com o mês mais recente aceito
   * (o corrente, pelo fuso das unidades) e o sugerido (o anterior), o primeiro mês e o limite por hora.
   */
  accountingExportOptions(): Promise<C.FiscalExportOptions>;
  /**
   * `GET /fiscal/accounting-export?legalEntityId&month` (`fiscal.export`, rede; ADR-0032): o ZIP do contador, com os
   * CSV dos lançamentos do mês e os XML das notas. Auditado. Recusas: `validation_failed` em `month` (mês que ainda não
   * começou), `resource.not_found` (CNPJ), `fiscal.export_limit_reached` (429, com `retryAfterSeconds`) e
   * `fiscal.export_too_large`. Salve com `saveFiscalFile` (o nome vem da API, só com o CNPJ e o mês).
   */
  downloadAccountingExport(query: C.FiscalAccountingExportQuery): Promise<FiscalFile>;

  // ------------------------------------------------------------ 0.60.0 (ADR-0049): descrição, numeração e IBS/CBS

  /**
   * `GET /fiscal/settings/:legalEntityId/description` (`fiscal.settings.manage`, rede): os modelos da descrição
   * automática e os campos ligados do CNPJ. Sem nada salvo, o padrão com `version` 0 (dados do paciente desligados).
   */
  descriptionConfig(legalEntityId: string): Promise<C.FiscalDescriptionConfig>;
  /**
   * `PUT /fiscal/settings/:legalEntityId/description`: `version` 0 cria; depois, a versão atual
   * (`resource.version_conflict`). Variável desconhecida no modelo: `validation_failed`. Campo desligado não é erro:
   * o trecho dele some da nota (a prévia avisa, com `fiscalTemplateHiddenFields`).
   */
  updateDescriptionConfig(
    legalEntityId: string,
    input: C.FiscalDescriptionConfigUpdate,
  ): Promise<C.FiscalDescriptionConfig>;
  /**
   * `GET /fiscal/settings/:legalEntityId/dps` (`fiscal.settings.manage`, rede): as sequências da DPS por ambiente e
   * série (o próximo número, o último usado, a última autorizada e a última transmissão) e as 30 DPS mais recentes.
   */
  dpsState(legalEntityId: string): Promise<C.FiscalDpsState>;
  /** `GET /fiscal/tax-rules` (`fiscal.settings.manage`, rede): as alíquotas e as classificações do IBS/CBS. */
  taxRules(): Promise<C.FiscalTaxRules>;
  /** `POST /fiscal/tax-rates` (`Idempotency-Key`) → 201. Período que cruza com outro vigente: `fiscal.tax_rule_overlap`. */
  createTaxRate(input: C.FiscalTaxRateCreate): Promise<C.FiscalTaxRate>;
  /** `POST /fiscal/tax-rates/:id/revoke` → 200, com o motivo. Já revogada: `fiscal.tax_rule_revoked`. */
  revokeTaxRate(id: string, input: C.FiscalTaxRevoke): Promise<C.FiscalTaxRate>;
  /** `POST /fiscal/tax-classifications` (`Idempotency-Key`) → 201. Mesmo código no período: `fiscal.tax_rule_overlap`. */
  createTaxClassification(input: C.FiscalTaxClassificationCreate): Promise<C.FiscalTaxClassification>;
  /** `POST /fiscal/tax-classifications/:id/revoke` → 200, com o motivo. Já revogada: `fiscal.tax_rule_revoked`. */
  revokeTaxClassification(id: string, input: C.FiscalTaxRevoke): Promise<C.FiscalTaxClassification>;
  /**
   * `POST /fiscal/previews` (`fiscal.read` na unidade da venda) → 200: a prévia da nota de uma venda confirmada, SEM
   * valor fiscal (`preview: true`): não reserva número nem grava. CPF do tomador mascarado. Venda em rascunho ou
   * cancelada: `fiscal.preview_unavailable`.
   */
  preview(input: C.FiscalPreviewRequest): Promise<C.FiscalPreview>;
  /** `GET /fiscal/documents/:id/content` (`fiscal.read`): o retrato da nota (descrição, linhas com lote e tributos). */
  documentContent(id: string): Promise<C.FiscalDocumentContent>;
  /** `GET /fiscal/diagnostics` (`fiscal.settings.manage`, rede): o painel 🟢🟡🔴⚪ de cada CNPJ (só conferências locais). */
  diagnostics(): Promise<C.FiscalDiagnostics>;

  /**
   * `POST /fiscal/settings/:legalEntityId/national-test` (`fiscal.settings.manage`, rede; `Idempotency-Key`) → 200: envia
   * uma DPS fictícia de R$ 1,00, sem tomador, à Produção Restrita (0.80.0, ADR-0049 §4.11). A recusa da Sefin vem no
   * resultado (`rejected`). Recusas daqui: `fiscal.national_test_certificate` e `fiscal.national_test_incomplete`, esta
   * com a lista do que falta. Cada chamada gasta um número de teste.
   */
  sendNationalTest(legalEntityId: string): Promise<C.FiscalNationalTest>;

  // ------------------------------------------------------------ 0.63.0 (ADR-0049 etapa 2): tabela do IBPT

  /**
   * `GET /fiscal/settings/:legalEntityId/ibpt` (`fiscal.settings.manage`, rede): a situação, a tabela em uso e o
   * histórico do CNPJ. O token nunca volta: só `tokenConfigured` e desde quando.
   */
  ibpt(legalEntityId: string): Promise<C.FiscalIbptState>;
  /**
   * `PUT /fiscal/settings/:legalEntityId/ibpt`: liga, desliga e troca o token. Sem `token`, o guardado continua; `null`
   * apaga. `version` 0 cria; depois, a atual (`resource.version_conflict`). Ligar sem token: `fiscal.ibpt_token_required`.
   */
  updateIbpt(legalEntityId: string, input: C.FiscalIbptUpdate): Promise<C.FiscalIbptState>;
  /**
   * `POST …/ibpt/sync` → 200: `test` ("Testar conexão") só consulta e mostra; `sync` ("Sincronizar agora") guarda a tabela
   * nova. Recusas: `fiscal.ibpt_token_required`, `_config_incomplete`, `_token_rejected`, `_code_not_found`,
   * `_table_expired` e `_unavailable` (503). Depois da recusa, recarregue o estado: a última consulta mudou.
   */
  syncIbpt(legalEntityId: string, mode: C.FiscalIbptSyncRequest["mode"]): Promise<C.FiscalIbptSync>;
  /**
   * `POST …/ibpt/import` → 200: o CSV oficial, com o nome original (é ele que diz o estado). Recusas:
   * `fiscal.ibpt_file_invalid` (também acima de 5 MB), `_file_other_uf`, `_code_not_found` e `_table_expired`.
   */
  importIbptTable(legalEntityId: string, file: File): Promise<C.FiscalIbptSync>;
  /**
   * `POST …/ibpt/rates` (`Idempotency-Key`) → 201: preenchimento manual autorizado, com motivo. Vale antes da tabela
   * automática até vencer ou ser restaurada. Tabela já vencida: `fiscal.ibpt_table_expired`.
   */
  saveIbptRate(legalEntityId: string, input: C.FiscalIbptManualRate): Promise<C.FiscalIbptState>;
  /** `POST …/ibpt/restore` → 200, com o motivo: volta à tabela automática. Sem manual: `fiscal.ibpt_no_manual_rate`. */
  restoreIbpt(legalEntityId: string, input: C.FiscalIbptRestore): Promise<C.FiscalIbptState>;
}

export function createFiscalData(session: C.SessionContext): FiscalData {
  const header = unitHeaders(session);
  return {
    settings: async () =>
      parseData(C.FiscalSettingsListSchema, await browserApi.GET("/api/v1/fiscal/settings", { params: { header } })),
    updateSettings: async (legalEntityId, input) =>
      parseData(
        C.FiscalSettingsSchema,
        await browserApi.PUT("/api/v1/fiscal/settings/{legalEntityId}", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
          body: parseInput(C.FiscalSettingsUpdateRequestSchema, input),
        }),
      ),
    documents: async (query) =>
      parseData(
        C.FiscalDocumentPageSchema,
        await browserApi.GET("/api/v1/fiscal/documents", {
          params: { query: queryOf(C.FiscalDocumentListQuerySchema, query), header },
        }),
      ),
    saleNotes: async (saleId) =>
      parseData(
        C.FiscalSaleNotesSchema,
        await browserApi.GET("/api/v1/fiscal/sales/{saleId}/notes", {
          params: { path: { saleId: pathId(saleId) }, header },
        }),
      ),
    document: async (id) =>
      parseData(
        C.FiscalDocumentSchema,
        await browserApi.GET("/api/v1/fiscal/documents/{id}", { params: { path: { id: pathId(id) }, header } }),
      ),
    enqueue: async (input) =>
      parseData(
        C.FiscalDocumentSchema,
        await browserApi.POST("/api/v1/fiscal/documents", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FiscalDocumentCreateRequestSchema, input),
        }),
      ),
    retry: async (id, channelReviewed) =>
      parseData(
        C.FiscalDocumentSchema,
        await browserApi.POST("/api/v1/fiscal/documents/{id}/retry", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: channelReviewed ? { channelReviewed: true } : {},
        }),
      ),
    cancel: async (id, input) =>
      parseData(
        C.FiscalDocumentSchema,
        await browserApi.POST("/api/v1/fiscal/documents/{id}/cancel", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalDocumentCancelRequestSchema, input),
        }),
      ),
    certificate: async (legalEntityId) =>
      parseData(
        C.FiscalCertificateStateSchema,
        await browserApi.GET("/api/v1/fiscal/settings/{legalEntityId}/certificate", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
        }),
      ),
    uploadCertificate: async (legalEntityId, input) =>
      parseData(
        C.FiscalCertificateStateSchema,
        await browserApi.POST("/api/v1/fiscal/settings/{legalEntityId}/certificate", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalCertificateUploadRequestSchema, input),
        }),
      ),
    downloadXml: async (id) => {
      const result = await browserApi.GET("/api/v1/fiscal/documents/{id}/xml", {
        params: { path: { id: pathId(id) }, header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      const fileName = FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ?? "NFSe.xml";
      return { fileName, blob: result.data };
    },
    downloadDanfse: async (id) => {
      const result = await browserApi.GET("/api/v1/fiscal/documents/{id}/danfse", {
        params: { path: { id: pathId(id) }, header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      const fileName = FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ?? "DANFSe.pdf";
      return { fileName, blob: result.data };
    },
    removeCertificate: async (legalEntityId) =>
      parseData(
        C.FiscalCertificateStateSchema,
        await browserApi.DELETE("/api/v1/fiscal/settings/{legalEntityId}/certificate", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
        }),
      ),
    accountingExportOptions: async () =>
      parseData(
        C.FiscalExportOptionsSchema,
        await browserApi.GET("/api/v1/fiscal/accounting-export/options", { params: { header } }),
      ),
    downloadAccountingExport: async (query) => {
      const result = await browserApi.GET("/api/v1/fiscal/accounting-export", {
        params: { query: queryOf(C.FiscalAccountingExportQuerySchema, query), header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      const fileName =
        FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ?? "exportacao-contabil.zip";
      return { fileName, blob: result.data };
    },
    descriptionConfig: async (legalEntityId) =>
      parseData(
        C.FiscalDescriptionConfigSchema,
        await browserApi.GET("/api/v1/fiscal/settings/{legalEntityId}/description", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
        }),
      ),
    updateDescriptionConfig: async (legalEntityId, input) =>
      parseData(
        C.FiscalDescriptionConfigSchema,
        await browserApi.PUT("/api/v1/fiscal/settings/{legalEntityId}/description", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
          body: parseInput(C.FiscalDescriptionConfigUpdateSchema, input),
        }),
      ),
    dpsState: async (legalEntityId) =>
      parseData(
        C.FiscalDpsStateSchema,
        await browserApi.GET("/api/v1/fiscal/settings/{legalEntityId}/dps", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
        }),
      ),
    taxRules: async () =>
      parseData(C.FiscalTaxRulesSchema, await browserApi.GET("/api/v1/fiscal/tax-rules", { params: { header } })),
    createTaxRate: async (input) =>
      parseData(
        C.FiscalTaxRateSchema,
        await browserApi.POST("/api/v1/fiscal/tax-rates", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FiscalTaxRateCreateSchema, input),
        }),
      ),
    revokeTaxRate: async (id, input) =>
      parseData(
        C.FiscalTaxRateSchema,
        await browserApi.POST("/api/v1/fiscal/tax-rates/{id}/revoke", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalTaxRevokeSchema, input),
        }),
      ),
    createTaxClassification: async (input) =>
      parseData(
        C.FiscalTaxClassificationSchema,
        await browserApi.POST("/api/v1/fiscal/tax-classifications", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FiscalTaxClassificationCreateSchema, input),
        }),
      ),
    revokeTaxClassification: async (id, input) =>
      parseData(
        C.FiscalTaxClassificationSchema,
        await browserApi.POST("/api/v1/fiscal/tax-classifications/{id}/revoke", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalTaxRevokeSchema, input),
        }),
      ),
    preview: async (input) =>
      parseData(
        C.FiscalPreviewSchema,
        await browserApi.POST("/api/v1/fiscal/previews", {
          params: { header },
          body: parseInput(C.FiscalPreviewRequestSchema, input),
        }),
      ),
    documentContent: async (id) =>
      parseData(
        C.FiscalDocumentContentSchema,
        await browserApi.GET("/api/v1/fiscal/documents/{id}/content", { params: { path: { id: pathId(id) }, header } }),
      ),
    diagnostics: async () =>
      parseData(C.FiscalDiagnosticsSchema, await browserApi.GET("/api/v1/fiscal/diagnostics", { params: { header } })),
    distribution: async () =>
      parseData(
        C.FiscalDistributionSyncListSchema,
        await browserApi.GET("/api/v1/fiscal/distribution", { params: { header } }),
      ),
    updateDistribution: async (legalEntityId, input) =>
      parseData(
        C.FiscalDistributionSyncSchema,
        await browserApi.PUT("/api/v1/fiscal/distribution/{legalEntityId}", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
          body: parseInput(C.FiscalDistributionUpdateRequestSchema, input),
        }),
      ),
    requestDistribution: async (legalEntityId) =>
      parseData(
        C.FiscalDistributionSyncSchema,
        await browserApi.POST("/api/v1/fiscal/distribution/{legalEntityId}/run", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
        }),
      ),
    distributionNotes: async (query) =>
      parseData(
        C.FiscalDistributionNotePageSchema,
        await browserApi.GET("/api/v1/fiscal/distribution/notes", {
          params: { query: queryOf(C.FiscalDistributionNoteListQuerySchema, query), header },
        }),
      ),
    distributionSummary: async (query) =>
      parseData(
        C.FiscalDistributionSummarySchema,
        await browserApi.GET("/api/v1/fiscal/distribution/summary", {
          params: { query: queryOf(C.FiscalDistributionSummaryQuerySchema, query), header },
        }),
      ),
    distributionNote: async (id) =>
      parseData(
        C.FiscalDistributionNoteDetailSchema,
        await browserApi.GET("/api/v1/fiscal/distribution/notes/{id}", {
          params: { path: { id: pathId(id) }, header },
        }),
      ),
    createDistributionPayable: async (id) =>
      parseData(
        C.FiscalDistributionNoteDetailSchema,
        await browserApi.POST("/api/v1/fiscal/distribution/notes/{id}/payable", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
        }),
      ),
    downloadDistributionXml: async (id) => {
      const result = await browserApi.GET("/api/v1/fiscal/distribution/notes/{id}/xml", {
        params: { path: { id: pathId(id) }, header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      const fileName = FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ?? "NFSe.xml";
      return { fileName, blob: result.data };
    },
    nfeDocuments: async (query) =>
      parseData(
        C.NfeDocumentPageSchema,
        await browserApi.GET("/api/v1/fiscal/nfe-documents", {
          params: { query: queryOf(C.NfeDocumentListQuerySchema, query), header },
        }),
      ),
    nfePending: async (query = {}) =>
      parseData(
        C.NfeDocumentPendingSchema,
        await browserApi.GET("/api/v1/fiscal/nfe-documents/pending", {
          params: { query: queryOf(C.NfeDocumentPendingQuerySchema, query), header },
        }),
      ),
    nfeDocument: async (id) =>
      parseData(
        C.NfeDocumentDetailSchema,
        await browserApi.GET("/api/v1/fiscal/nfe-documents/{id}", { params: { path: { id: pathId(id) }, header } }),
      ),
    storeNfe: (unitId, file) => uploadNfe(session, unitId, file),
    createNfePayables: async (id) =>
      parseData(
        C.NfeDocumentDetailSchema,
        await browserApi.POST("/api/v1/fiscal/nfe-documents/{id}/payable", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
        }),
      ),
    downloadNfeXml: async (id) => {
      const result = await browserApi.GET("/api/v1/fiscal/nfe-documents/{id}/xml", {
        params: { path: { id: pathId(id) }, header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      const fileName = FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ?? "NFe.xml";
      return { fileName, blob: result.data };
    },
    sendNationalTest: async (legalEntityId) =>
      parseData(
        C.FiscalNationalTestSchema,
        await browserApi.POST("/api/v1/fiscal/settings/{legalEntityId}/national-test", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header: creationHeaders(session) },
        }),
      ),
    ibpt: async (legalEntityId) =>
      parseData(
        C.FiscalIbptStateSchema,
        await browserApi.GET("/api/v1/fiscal/settings/{legalEntityId}/ibpt", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
        }),
      ),
    updateIbpt: async (legalEntityId, input) =>
      parseData(
        C.FiscalIbptStateSchema,
        await browserApi.PUT("/api/v1/fiscal/settings/{legalEntityId}/ibpt", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
          body: parseInput(C.FiscalIbptUpdateSchema, input),
        }),
      ),
    syncIbpt: async (legalEntityId, mode) =>
      parseData(
        C.FiscalIbptSyncSchema,
        await browserApi.POST("/api/v1/fiscal/settings/{legalEntityId}/ibpt/sync", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
          body: parseInput(C.FiscalIbptSyncRequestSchema, { mode }),
        }),
      ),
    importIbptTable: async (legalEntityId, file) => {
      if (file.size === 0 || file.size > C.FISCAL_IBPT_FILE_MAX_BYTES)
        throw new ProblemError(problemFromCode("fiscal.ibpt_file_invalid"));
      return parseData(
        C.FiscalIbptSyncSchema,
        await browserApi.POST("/api/v1/fiscal/settings/{legalEntityId}/ibpt/import", {
          params: {
            path: { legalEntityId: pathId(legalEntityId) },
            header: {
              ...header,
              "Content-Type": C.FISCAL_IBPT_FILE_TYPE,
              // O cabeçalho HTTP não leva acento: o nome vai em percent-encoding, sem o caminho.
              [C.FISCAL_IBPT_FILE_NAME_HEADER]: encodeURIComponent(file.name.split(/[\\/]/).pop() ?? file.name),
            } as never,
          },
          // O corpo vai como os próprios bytes do arquivo.
          body: file as never,
          bodySerializer: (body: unknown) => body as Blob,
        }),
      );
    },
    saveIbptRate: async (legalEntityId, input) =>
      parseData(
        C.FiscalIbptStateSchema,
        await browserApi.POST("/api/v1/fiscal/settings/{legalEntityId}/ibpt/rates", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalIbptManualRateSchema, input),
        }),
      ),
    restoreIbpt: async (legalEntityId, input) =>
      parseData(
        C.FiscalIbptStateSchema,
        await browserApi.POST("/api/v1/fiscal/settings/{legalEntityId}/ibpt/restore", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalIbptRestoreSchema, input),
        }),
      ),
    advanceTaxes: async (query) =>
      parseData(
        C.FiscalAdvanceTaxSummarySchema,
        await browserApi.GET("/api/v1/fiscal/advance-taxes", {
          params: { query: queryOf(C.FiscalAdvanceTaxQuerySchema, query), header },
        }),
      ),
    advanceTaxSales: async (query) =>
      parseData(
        C.FiscalAdvanceTaxSalePageSchema,
        await browserApi.GET("/api/v1/fiscal/advance-taxes/sales", {
          params: { query: queryOf(C.FiscalAdvanceTaxSaleQuerySchema, query), header },
        }),
      ),
    assessment: async (query) =>
      parseData(
        C.FiscalAssessmentSchema,
        await browserApi.GET("/api/v1/fiscal/assessments", {
          params: { query: queryOf(C.FiscalAssessmentQuerySchema, query), header },
        }),
      ),
    closeAssessment: async (input) =>
      parseData(
        C.FiscalAssessmentSchema,
        await browserApi.POST("/api/v1/fiscal/assessments/closings", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.AssessmentCloseRequestSchema, input),
        }),
      ),
    reopenAssessment: async (id, input) =>
      parseData(
        C.FiscalAssessmentSchema,
        await browserApi.POST("/api/v1/fiscal/assessments/closings/{id}/reopen", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AssessmentReopenRequestSchema, input),
        }),
      ),
    adjustAssessment: async (input) =>
      parseData(
        C.FiscalAssessmentSchema,
        await browserApi.POST("/api/v1/fiscal/assessments/adjustments", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.AssessmentAdjustmentCreateRequestSchema, input),
        }),
      ),
    revokeAssessmentAdjustment: async (id, input) =>
      parseData(
        C.FiscalAssessmentSchema,
        await browserApi.POST("/api/v1/fiscal/assessments/adjustments/{id}/revoke", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AssessmentAdjustmentRevokeRequestSchema, input),
        }),
      ),
    informOfficialAssessment: async (input) =>
      parseData(
        C.FiscalAssessmentSchema,
        await browserApi.PUT("/api/v1/fiscal/assessments/official", {
          params: { header },
          body: parseInput(C.AssessmentOfficialUpdateRequestSchema, input),
        }),
      ),
    assessmentSplit: async (query) =>
      parseData(
        C.AssessmentSplitSchema,
        await browserApi.GET("/api/v1/fiscal/assessments/split", {
          params: { query: queryOf(C.AssessmentSplitQuerySchema, query), header },
        }),
      ),
    withholdings: async (query) =>
      parseData(
        C.FiscalWithholdingReportSchema,
        await browserApi.GET("/api/v1/fiscal/withholdings", {
          params: { query: queryOf(C.FiscalWithholdingQuerySchema, query), header },
        }),
      ),
    downloadWithholdings: async (query) => {
      const result = await browserApi.GET("/api/v1/fiscal/withholdings/export", {
        params: { query: queryOf(C.FiscalWithholdingExportQuerySchema, query), header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      const fileName =
        FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ??
        C.withholdingExportFileName(query.side, query.month, query.format);
      return { fileName, blob: result.data as Blob };
    },
    credits: async (query) =>
      parseData(
        C.FiscalCreditPageSchema,
        await browserApi.GET("/api/v1/fiscal/credits", {
          params: { query: queryOf(C.FiscalCreditListQuerySchema, query), header },
        }),
      ),
    creditSummary: async (query) =>
      parseData(
        C.FiscalCreditSummarySchema,
        await browserApi.GET("/api/v1/fiscal/credits/summary", {
          params: { query: queryOf(C.FiscalCreditSummaryQuerySchema, query), header },
        }),
      ),
    credit: async (id) =>
      parseData(
        C.FiscalCreditDetailSchema,
        await browserApi.GET("/api/v1/fiscal/credits/{id}", { params: { path: { id: pathId(id) }, header } }),
      ),
    confirmCredits: async (input) =>
      parseData(
        C.FiscalCreditBatchResultSchema,
        await browserApi.POST("/api/v1/fiscal/credits/confirm", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FiscalCreditBatchRequestSchema, input),
        }),
      ),
    confirmCredit: async (id, input) =>
      parseData(
        C.FiscalCreditDetailSchema,
        await browserApi.POST("/api/v1/fiscal/credits/{id}/confirm", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalCreditConfirmRequestSchema, input),
        }),
      ),
    refuseCredit: async (id, input) =>
      parseData(
        C.FiscalCreditDetailSchema,
        await browserApi.POST("/api/v1/fiscal/credits/{id}/refuse", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalCreditRefuseRequestSchema, input),
        }),
      ),
    reverseCredit: async (id, input) =>
      parseData(
        C.FiscalCreditDetailSchema,
        await browserApi.POST("/api/v1/fiscal/credits/{id}/reverse", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalCreditReverseRequestSchema, input),
        }),
      ),
    creditLosses: async (query = {}) =>
      parseData(
        C.FiscalCreditLossListSchema,
        await browserApi.GET("/api/v1/fiscal/credits/losses", {
          params: { query: queryOf(C.FiscalCreditLossQuerySchema, query), header },
        }),
      ),
    reviewCreditLoss: async (source, id, input) =>
      parseData(
        C.FiscalCreditLossListSchema,
        await browserApi.POST("/api/v1/fiscal/credits/losses/{source}/{id}/review", {
          params: { path: { source, id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalCreditLossReviewRequestSchema, input),
        }),
      ),
  };
}
