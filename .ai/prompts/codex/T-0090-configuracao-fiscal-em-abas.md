# T-0090 — Configuração fiscal em 11 abas, prévia da nota e retrato da nota

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` e `apps/web/AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0090.json`.
- **Contratos 0.60.0** (ADR-0049, `.ai/decisions/ADR-0049-nfse-descricao-automatica-retrato-fiscal-e-regras-por-vigencia.md`,
  seções 4.1 a 4.8). Leia em `packages/contracts/src/`:
  - `fiscal-config.ts`: descrição por CNPJ, sequências da DPS, alíquotas e classificações do IBS/CBS, prévia, retrato e
    diagnóstico;
  - `fiscal-description.ts`: o motor da descrição (o mesmo da API) e as constantes;
  - `fiscal.ts`: `FiscalSettings` com `establishment` e `FiscalEstablishmentUpdateSchema`.
  Importe, não edite.
- A fachada (`src/features/fiscal/data.ts`) e a API fictícia (`src/mocks/fiscal/data.ts` e
  `src/mocks/fiscal/description.ts`) já estão prontas para 0.60.0. Não mexa nelas.

## 1. O pedido

O proprietário pediu em 15/12/2026 uma configuração fiscal completa e organizada. Nesta tarefa:
1. **Painel de diagnóstico** no topo da página "Configuração fiscal".
2. **11 abas por CNPJ**, nesta ordem:
   1. Dados do estabelecimento;
   2. Certificado digital;
   3. Configuração da NFS-e;
   4. Descrição automática;
   5. ISS;
   6. IBS e CBS;
   7. Transparência tributária – IBPT;
   8. Série e numeração da DPS;
   9. Integrações;
   10. Diagnóstico fiscal;
   11. Histórico de alterações.
3. **Prévia da nota** na venda, marcada "PRÉVIA — SEM VALOR FISCAL".
4. **Retrato da nota** no detalhe da nota.

Palavras dele sobre a interface: "moderna, limpa, responsiva. Campos condicionais, máscaras, explicações ao passar o
mouse, validação em tempo real, indicadores visuais, botões bem posicionados, alertas de inconsistências, confirmação de
salvamento, registro de usuário, data e hora das alterações. Sem excesso de cores, textos ou cartões."

**Nada aqui emite nota real nem liga a produção.** A produção continua travada no servidor
(`fiscal.national_production_locked`); a tela só mostra a recusa.

## 2. O que já existe

- **Página:** `src/app/(app)/fiscal/configuracao/page.tsx` → `FiscalSettingsPage` (`src/features/fiscal/settings.tsx`).
  Hoje é uma `Section` por CNPJ com um `SupplyForm` (de `@/features/sales/form-errors`) que salva tudo com
  `api.updateSettings`. Tem `CertificateCard` (`certificate.tsx`) e `NationalSettingsFields` + `nationalDefaults`
  (`national-settings.tsx`). O conflito de versão já recarrega com a mensagem atual; mantenha esse comportamento.
- **Auxiliares** em `src/features/fiscal/shared.tsx`: `FiscalPage`, `useFiscal` (`api`, `session`, `canWriteAt`),
  `useLoad`, `LoadState`, `Section`, `Result`, `Field`, `Table`, `formatMoney`, `FiscalBadges`, `dateTime`.
- **Venda:** `SaleFiscalSection` (`sale-section.tsx`), mostrada no detalhe da venda. Já põe a nota na fila
  (`api.enqueue`) quando a venda está paga e sem nota válida.
- **Detalhe da nota:** `detail.tsx` (`/fiscal/[id]`).
- **Componentes:** `src/components/ui/` (`tabs`, `dialog`, `tooltip`, `switch`, `table`, `badge`, `alert`,
  `textarea`, `select`, `checkbox`, `toggle-group`) e `src/components/ds/` (`form-field`, `page-header`,
  `empty-state`).
- **Permissões:**
  - a configuração exige `fiscal.settings.manage` (rede), como hoje;
  - a prévia exige `fiscal.read`; "Emitir nota fiscal" exige `fiscal.write` na unidade (`canWriteAt`);
  - o histórico exige `admin.audit.read` (rede).

### 2.1 Fachada (`FiscalData`), funções novas

Funções que já existiam e continuam: `settings`, `updateSettings`, `certificate`, `uploadCertificate`,
`removeCertificate`, `documents`, `document`, `enqueue`, `retry`, `cancel`, os downloads e a exportação.

**Novas:**

| Função | O que faz |
|---|---|
| `descriptionConfig(legalEntityId)` | Os modelos, os campos ligados e "agrupar iguais" do CNPJ. Sem nada salvo, o padrão com `isDefault: true` e `version: 0` |
| `updateDescriptionConfig(legalEntityId, input)` | Grava. `version` 0 cria; depois, a versão atual (`resource.version_conflict`). Variável desconhecida ou fora do lugar: `validation_failed` no modelo |
| `dpsState(legalEntityId)` | As sequências por ambiente e série (próximo, último usado, última autorizada com o número da NFS-e, última transmissão, `current`) e as 30 DPS mais recentes |
| `taxRules()` | As alíquotas (`rates`) e as classificações (`classifications`) do IBS/CBS, da rede |
| `createTaxRate(input)` | `Idempotency-Key` → 201. Período que cruza com outro vigente do mesmo município: `fiscal.tax_rule_overlap` |
| `revokeTaxRate(id, { reason })` | Revoga com motivo (5 a 300 caracteres). Já revogada: `fiscal.tax_rule_revoked` |
| `createTaxClassification(input)` | Mesmas regras, pelo código da classificação |
| `revokeTaxClassification(id, { reason })` | Revoga com motivo |
| `preview({ saleId })` | A prévia de uma venda confirmada (sem reservar número e sem gravar). Venda em rascunho ou cancelada: `fiscal.preview_unavailable` |
| `documentContent(id)` | O retrato da nota (`snapshot`), nulo enquanto a nota não saiu da fila |
| `diagnostics()` | Um painel por CNPJ: `status` e `checks` (`check`, `label`, `status`, `message`, `fix`) |

O histórico usa a fachada de administração, que já existe: `createAdminData(session).listAuditEvents({ entityType,
entityId, cursor, limit })`, de `@/features/admin/data` (importe, não edite).

### 2.2 Contratos que a tela usa

- **Descrição:**
  - `FISCAL_DESCRIPTION_FIELDS` e `FISCAL_DESCRIPTION_FIELD_LABELS`;
  - `FISCAL_DESCRIPTION_DEFAULT_FIELDS` e `FISCAL_DESCRIPTION_SENSITIVE_FIELDS` (nome, CPF e nascimento do paciente);
  - `FISCAL_NOTE_VARIABLES` e `FISCAL_ITEM_VARIABLES` (as chaves são os nomes das variáveis);
  - `FISCAL_DEFAULT_NOTE_TEMPLATE` e `FISCAL_DEFAULT_ITEM_TEMPLATE`;
  - os limites `FISCAL_NOTE_TEMPLATE_MAX_LENGTH`, `FISCAL_ITEM_TEMPLATE_MAX_LENGTH` e `FISCAL_DESCRIPTION_MAX_LENGTH`;
  - as funções `validateFiscalTemplates`, `fiscalTemplateHiddenFields` e `buildFiscalDescription`;
  - `FISCAL_DEFAULT_SERVICE_DESCRIPTION`.
- **Tributos:** `computeIbsCbs`, `fiscalIssCents`, `approximateTaxesText`, `formatFiscalMoney` e `formatFiscalPercent`.
- **Rótulos:**
  - `FISCAL_DIAGNOSTIC_STATUS_LABELS`;
  - `FISCAL_ISSUER_CHANNEL_LABELS`, `FISCAL_OPERATION_NATURE_LABELS` e `FISCAL_TAX_REGIME_LABELS`;
  - `FISCAL_APPLICATION_WAIT_MAX_MINUTES`.

## 3. O que fazer

### 3.1 Estrutura da página

- **Topo: o painel de diagnóstico** (3.2).
- **Abaixo, o CNPJ:** com um só CNPJ, o nome e o CNPJ formatado; com mais, uma escolha (abas ou select) com o nome, o
  CNPJ e o indicador do diagnóstico de cada um.
- **As 11 abas do CNPJ escolhido**, com `Tabs`.
  - Em telas estreitas, a lista de abas rola na horizontal ou vira um select. Nada de rolagem lateral da página a
    375 px.
  - A aba aberta fica na URL (`?aba=descricao`, por exemplo), para o link e o voltar do navegador. Use nomes simples,
    sem dados.
- **Uma configuração por CNPJ, salva de uma vez.**
  - As abas 1, 3, 5, 7, 8 e 9 editam o mesmo `FiscalSettingsUpdateRequest` (com `version`). Ficam num único formulário,
    com o botão "Salvar configuração" sempre visível no fim da área das abas.
  - Os campos de uma aba escondida continuam no formulário (não perca o que foi digitado ao trocar de aba).
  - Erro de validação numa aba escondida: marque a aba com o número de erros e, ao salvar, abra a primeira aba com
    erro e leve o foco ao primeiro campo.
  - Ao sair com alterações não salvas (trocar de CNPJ), pergunte antes.
  - Depois de salvar: "Configuração de {CNPJ} salva." e o registro "Alterada por {nome} em {data e hora}" (de
    `updated`).
- **As abas 2, 4, 6, 10 e 11 têm a própria ação** (certificado, descrição, regras, diagnóstico e histórico) e não usam o
  botão "Salvar configuração".

### 3.2 Painel de diagnóstico (topo) e aba 10

- **Uma linha por CNPJ:**
  - o indicador 🟢🟡🔴⚪ com o texto de `FISCAL_DIAGNOSTIC_STATUS_LABELS` (nunca só a cor ou o emoji);
  - o nome, o CNPJ e a contagem de pendências e erros;
  - a data e hora da conferência (`checkedAt`).
- **Botão "Validar configuração fiscal":** chama `diagnostics()` de novo e anuncia o resultado em `role="status"`
  ("Conferência concluída: 2 erros e 1 pendência em {CNPJ}.").
- **Aba 10, "Diagnóstico fiscal":** a lista completa do CNPJ, na ordem da API.
  - Cada item com o indicador, o `label`, a `message` e, quando houver, o `fix` ("Como resolver: …").
  - Item com erro ou pendência que a tela resolve: um link que abre a aba certa. Por exemplo, `certificate` → aba 2,
    `description` → aba 4, `ibs_cbs` e `tax_classification` → aba 6, `dps_series` e `dps_numbering` → aba 8,
    `issuer_channel` → aba 9.
- Recarregue o diagnóstico depois de salvar qualquer aba.

### 3.3 As abas

**1. Dados do estabelecimento**
- Campos:
  - "Emitir nota automaticamente quando a venda for paga" (`enabled`);
  - inscrição municipal, código IBGE do município e regime tributário;
  - `establishment`: CNAE (7 dígitos; mostre com a máscara `0000-0/00`, envie só os dígitos), natureza da operação
    (`FISCAL_OPERATION_NATURE_LABELS`) e município de incidência (IBGE; vazio = o do CNPJ);
  - "Esperar a aplicação antes de emitir" (`applicationWaitMinutes`, 0 a 1.440 minutos).
- Explicação da espera (dica ao passar o mouse e texto curto):
  - 0 = a nota sai no pagamento, como hoje;
  - com minutos, a nota da dose para aplicar na hora espera a aplicação para sair com o lote;
  - pacote e aplicação futura saem no pagamento, sem lote.
- Natureza diferente de "Tributável", ou município de incidência diferente do município do CNPJ: alerta
  "A emissão automática atende só a operação tributável no município do CNPJ."

**2. Certificado digital**
- O `CertificateCard` atual, sem mudar o comportamento (envio cifrado, senha nunca mostrada, vencimento).

**3. Configuração da NFS-e**
- Campos:
  - código de tributação nacional (6 dígitos) e descrição do serviço;
  - o ambiente do emissor nacional (desligado, Produção Restrita, produção);
  - NBS (9 dígitos), regime especial, "Informar a alíquota do ISS na DPS";
  - CST, cClassTrib e cIndOp do IBS/CBS.
- Reaproveite o `NationalSettingsFields`, separando dele o que vai para as abas 5, 7, 8 e 9.
- "Produção" é uma escolha que o servidor recusa enquanto a trava não abrir. Mostre a recusa com a mensagem da API e
  um aviso fixo: "Produção emite notas com valor fiscal. Só com o OK do proprietário e do contador."
- **Dicas ao passar o mouse:**
  - NBS: "Código da Nomenclatura Brasileira de Serviços, 9 dígitos. Confirme com o contador.";
  - cClassTrib: "Os 3 primeiros dígitos são o CST.".

**4. Descrição automática** (o centro desta tarefa)
- **Título da seção:** "Descrição automática da nota fiscal".
- **Interruptores**, um por campo, com os rótulos de `FISCAL_DESCRIPTION_FIELD_LABELS`:
  - os dados do paciente (`FISCAL_DESCRIPTION_SENSITIVE_FIELDS`) ficam num grupo à parte, "Dados do paciente (LGPD)";
  - **ligar um deles pede confirmação** num diálogo: "Os dados do paciente vão para a nota fiscal, que o tomador, a
    prefeitura e o contador recebem. Ligue só se houver necessidade fiscal. Na prévia o CPF aparece mascarado; na nota
    ele sai inteiro.", com "Ligar mesmo assim" e "Cancelar";
  - **lote ou validade desligados:** alerta "A nota sai sem a rastreabilidade do lote.".
- **"Agrupar vacinas iguais"** (`groupItems`), com a explicação: mesmo produto, lote, validade e valor unitário viram
  uma linha.
- **Dois editores** (`textarea`), "Modelo da nota" e "Modelo de cada vacina":
  - contador de caracteres com os limites dos contratos;
  - abaixo de cada um, as variáveis do lugar (`FISCAL_NOTE_VARIABLES` ou `FISCAL_ITEM_VARIABLES`) como botões que
    inserem `{{nome}}` na posição do cursor;
  - variável de campo desligado aparece marcada ("desligado") e, se usada, gera o aviso de
    `fiscalTemplateHiddenFields`: "O trecho de {rótulo} some da nota porque o campo está desligado.";
  - **validação em tempo real** com `validateFiscalTemplates`, a mensagem sob o editor certo e o botão de salvar
    desabilitado enquanto houver erro.
- **Prévia ao vivo**, ao lado nos computadores e abaixo no celular:
  - monte com `buildFiscalDescription`, a cada mudança, com **exemplos fictícios fixos** definidos na tela. Por
    exemplo, duas doses da "Vacina Exemplo A" (lote "LOTE-EX-01", validade 30/06/2027, R$ 290,00 cada, uma aplicada e
    outra não) e uma dose da "Vacina Exemplo B" com desconto. Nunca dados reais. O nome e o CPF do paciente do exemplo
    também fictícios, com `maskPersonalData: true`;
  - mostre o título "Exemplo com dados fictícios", a descrição (xDescServ), as informações complementares quando
    houver, o modo (completa, compacta ou continua nas informações complementares) e o tamanho ("1.245 de 2.000
    caracteres");
  - erro do motor (`ok: false`): mostre as mensagens.
- **Ações:**
  - "Salvar descrição" grava com a `version` atual; conflito de versão recarrega com aviso;
  - "Restaurar o padrão" pede confirmação e preenche o formulário com os padrões dos contratos. Só grava quando a
    pessoa salvar;
  - mostre "Padrão do sistema" (`isDefault`) ou "Alterada por {nome} em {data e hora}".

**5. ISS**
- Alíquota do ISS (%), de 0 a 5, com vírgula.
- "ISS retido pelo tomador quando for empresa" (`establishment.issWithheld`).
- Código de tributação municipal (cTribMun, 3 dígitos), com a dica: "Quando o município pede. Confirme com o
  contador."
- **Simulação**, só de leitura: "Numa nota de R$ 580,00, o ISS é R$ 17,40", com `fiscalIssCents` e a alíquota
  digitada.

**6. IBS e CBS**
- **Duas tabelas, da rede** (vale para todos os CNPJs; diga isso no topo da aba):
  - **Alíquotas por vigência:** início, fim (ou "sem fim"), município (ou "todos"), CBS, IBS estadual, IBS municipal,
    "base sem o ISS", "soma ao total da nota", base legal, fonte, quem cadastrou e quando, e a situação (vigente,
    futura, encerrada, revogada, com o motivo);
  - **Classificações tributárias:** CST, cClassTrib, descrição, as três reduções, os NBS, a vigência, a base legal e a
    situação.
- **"Nova alíquota" e "Nova classificação"** em diálogos, com a validação dos contratos (`FiscalTaxRateCreateSchema` e
  `FiscalTaxClassificationCreateSchema`). Sobreposição: mostre a mensagem da API no formulário.
- **Botões "Preencher com os valores de 2026"**, um em cada diálogo, que só preenchem o formulário (**não gravam**):
  - alíquota: 01/01/2026 a 31/12/2026, CBS 0,90, IBS estadual 0,10, IBS municipal 0,00, base sem o ISS, não soma ao
    total, base legal "LC 214/2025, arts. 343 e 346 (alíquotas de teste de 2026)";
  - classificação: CST 200, cClassTrib 200029, "Serviços de saúde humana do Anexo III (vacinação)", reduções de 60, 60
    e 60, NBS 123011900, desde 01/01/2026, base legal "LC 214/2025, art. 128, II, art. 130 e Anexo III, item 20".
  - Ao lado: "Confira com o contador antes de salvar."
- **"Revogar"** pede o motivo (5 a 300 caracteres) num diálogo. Corrigir = revogar e cadastrar de novo; diga isso na
  ajuda.
- **Simulação:** "Numa nota de R$ 580,00 com o ISS desta configuração", com `computeIbsCbs`, a regra vigente hoje e a
  classificação do CNPJ (aba 3). Mostre a base, a CBS, o IBS estadual, o IBS municipal e o total, e o texto: "Valor
  informativo: na nota, quem calcula é a Sefin." Sem regra vigente: "Cadastre a alíquota e a classificação do período."
- As alíquotas fixas antigas (`cbsRate` e `ibsRate` da configuração) ficam num bloco recolhido, "Alíquotas fixas
  (usadas só sem regra vigente)".

**7. Transparência tributária – IBPT**
- Os percentuais aproximados (federal, estadual e municipal) da configuração (`national.approximateTaxes`), com
  vírgula.
- A prévia do texto da nota com `approximateTaxesText` sobre R$ 580,00 e a fonte "tabela informada pelo
  administrador".
- Aviso fixo:
  - "A consulta automática ao IBPT (token, atualização e importação do CSV) chega na próxima etapa.";
  - "Até lá, use os percentuais da tabela vigente do IBPT para o serviço.";
  - "Não use percentual inventado nem zero.".
- **Nenhum campo de token nesta tarefa.**

**8. Série e numeração da DPS**
- Campos (do formulário): série da DPS (1 a 49999) e próximo número.
- Dica: "O aplicativo próprio usa as séries 1 a 49999. O número só avança: um valor menor que o atual é ignorado.".
- **Painel, de `dpsState`:**
  - uma linha por ambiente e série: a série, o ambiente ("Produção Restrita" ou "Produção"), o próximo número, o último
    usado, a última autorizada (número da DPS **e** número da NFS-e, com a data) e a última transmissão;
  - a linha em uso (`current`) marcada "em uso".
- **Histórico das 30 DPS mais recentes** em tabela: série, número da DPS, situação, número da NFS-e, transmissão e
  emissão.
- Explique em uma linha: "O número da DPS é do sistema; o da NFS-e é dado pela prefeitura ou pela Sefin."

**9. Integrações**
- "Canal de emissão" (`establishment.issuerChannel`), com `FISCAL_ISSUER_CHANNEL_LABELS`.
- **"Sistema da prefeitura"** escolhido: alerta fixo "Sem integração: a emissão automática não sai por este canal.
  Emita pelo sistema da prefeitura (GISS Online em Maceió) até a integração."
- **Situação do emissor nacional**, só de leitura: o ambiente, o certificado (válido até…) e a trava da produção.
- Nada de URL, usuário ou senha de prefeitura nesta tarefa.

**10. Diagnóstico fiscal:** ver 3.2.

**11. Histórico de alterações**
- A lista de `listAuditEvents` com `entityType` `fiscal_settings` e `fiscal_description_settings` (com `entityId` =
  o CNPJ escolhido), mais `fiscal_tax_rate` e `fiscal_tax_classification` (da rede, sem `entityId`).
- Ordem: mais recente primeiro, com "Carregar mais" pelo cursor.
- Cada linha: data e hora, quem (`actor.name`), a ação (rótulo de `AUDIT_ACTION_LABELS`, de `@sl/contracts`) e um
  resumo curto do que mudou, quando o evento trouxer.
- Sem `admin.audit.read`: "O histórico é visto por quem tem acesso à auditoria." e nada mais.

### 3.4 Prévia na venda (`SaleFiscalSection`)

- **Botão "Visualizar prévia da nota"** para quem tem `fiscal.read`, em venda confirmada (paga ou não).
- **Diálogo amplo** (tela cheia no celular):
  - **no topo, fixo:** "PRÉVIA — SEM VALOR FISCAL" e o ambiente:
    - "Simulação (sem valor fiscal)";
    - "Produção Restrita (testes, sem valor fiscal)";
    - "Produção";
    - ou "Emissão não configurada".
    Contraste alto, sem confundir com nota autorizada (nada de "NFS-e nº");
  - **blocos:** prestador (razão social, CNPJ, inscrição, município), tomador (nome e documento mascarado como veio),
    unidade;
  - **descrição:** a descrição completa e as informações complementares;
  - **tabela das linhas:** vacina, pacote, lote, validade, aplicada, quantidade, valor unitário, desconto, total;
    "Lote: a registrar na aplicação" quando não houver;
  - **totais:** bruto, desconto, total;
  - **tributos:** a base, o ISS (alíquota e valor, retido ou não), a CBS, o IBS estadual e o IBS municipal (nominal,
    redução, efetiva e valor) e os tributos aproximados;
  - **DPS:** a série e o próximo número, com "não reservado pela prévia";
  - **conferência:** a lista `issues` (erros em vermelho com ícone, avisos em amarelo com ícone, sempre com texto).
- **Botões:**
  - "Validar dados fiscais": chama `preview` de novo e anuncia o resultado;
  - "Editar informações permitidas": só para quem tem `fiscal.settings.manage`; abre
    `/fiscal/configuracao?aba=descricao` do CNPJ em nova aba;
  - "Emitir nota fiscal":
    - **só quando `canEmit` e `fiscal.write` na unidade**;
    - pede confirmação ("Pôr a nota desta venda na fila de emissão? No ambiente {ambiente}.");
    - chama `enqueue`, como o botão que já existe;
    - sem `canEmit`, o botão não aparece e o motivo fica na lista de conferência;
  - "Cancelar": fecha.
- **Venda com nota válida** (`existingDocument`): mostre "Esta venda já tem nota ({situação})" com o link para o
  detalhe.

### 3.5 Retrato no detalhe da nota (`detail.tsx`)

- **Seção "O que a nota descreveu"**, com `documentContent`:
  - a data do retrato, a descrição, as informações complementares e o modo;
  - as linhas com lote e validade;
  - os tributos (o mesmo bloco da prévia, reaproveite o componente).
- **Retrato nulo:** "A nota ainda não saiu da fila: o retrato é gravado quando ela é preparada para o envio."
- **O retrato não muda:** diga uma vez, "Gravado na emissão: mudar a vacina, o lote ou o preço depois não muda esta
  nota."

## 4. O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, `src/components/ui/**`,
  `src/components/ds/**`, os contratos, `public/**`, os E2E (`e2e/**`), `tests/api/**`, `tests/fiscal/fixtures.ts` nem
  os testes de mock (`tests/fiscal/mock.test.ts`, `tests/fiscal/*-mock.test.ts`). São do Claude. Se faltar algo neles,
  escreva no relatório.
- Nada de CNPJ, inscrição ou dado de paciente real em código, teste ou exemplo. Os exemplos da prévia ao vivo são
  fictícios e fixos.
- Nada de CPF, token ou senha em `console`, storage ou URL. A URL só leva a aba (`?aba=`) e, se precisar, o id do CNPJ.
- Não ligue a produção nem a emissão automática por conta própria: a tela só envia o que a pessoa escolheu e salvou.
- Não crie regra fiscal nova na tela (alíquota, código, série): os valores sugeridos são só os de 3.3, aba 6, e só
  preenchem o formulário.
- Nenhuma dependência nova.

## 5. Testes (Vitest + Testing Library)

Use o mock como nos testes que já existem (`tests/fiscal/national-screens.test.tsx`: `vi.mock("@/features/fiscal/data",
…)` com `createFiscalMock`, `setup()` e as funções de `tests/fiscal/fixtures.ts`). `processFiscalQueue(admin())` tira
as notas da fila e grava o retrato e a DPS.

**No mínimo:**
- **Painel:** o indicador com texto por CNPJ. "Validar configuração fiscal" recarrega e anuncia o resultado. O link de
  um item abre a aba certa.
- **Abas:** as 11, na ordem, e a aba na URL.
- **Salvar:**
  - salvar numa aba guarda os campos das outras;
  - erro numa aba escondida marca a aba e abre ela ao salvar;
  - conflito de versão recarrega com aviso.
- **Descrição:**
  - padrão sem dados do paciente;
  - ligar o CPF pede confirmação, e "Cancelar" mantém desligado;
  - variável desconhecida mostra o erro e desabilita salvar;
  - inserir variável pelo botão;
  - a prévia ao vivo muda ao desligar o lote (e aparece o alerta da rastreabilidade);
  - "Restaurar o padrão" preenche sem gravar;
  - salvar grava e mostra quem alterou.
- **IBS e CBS:**
  - "Preencher com os valores de 2026" preenche sem gravar;
  - salvar a alíquota e a classificação;
  - a sobreposição mostra a mensagem;
  - revogar pede o motivo;
  - a simulação de R$ 580,00 mostra a base 562,60, a CBS 2,03, o IBS estadual 0,23 e o total 2,26 (ISS de 3%).
- **Série e numeração:** depois de uma nota do emissor nacional (`nationalNote` das fixtures, ou o caminho com
  `processFiscalQueue`), o painel mostra o próximo número, o último usado e a DPS no histórico.
- **Integrações:** "Sistema da prefeitura" mostra o alerta.
- **Histórico:** sem `admin.audit.read`, só a frase; com, a lista.
- **Prévia na venda:**
  - "PRÉVIA — SEM VALOR FISCAL" e o ambiente;
  - as linhas com "Lote: a registrar na aplicação";
  - "Emitir nota fiscal" pede confirmação e põe na fila;
  - sem `fiscal.write`, ou com nota existente, o botão não aparece;
  - venda em rascunho não oferece a prévia.
- **Retrato:** nota na fila mostra a frase do retrato nulo; depois de `processFiscalQueue`, a descrição e as linhas.

Ajuste só o necessário em `tests/fiscal/screens.test.tsx` e `tests/fiscal/national-screens.test.tsx` se quebrarem por
causa das abas (por exemplo, abrir a aba antes de procurar o campo).

**Acessibilidade:**
- abas com teclado (setas) e `aria-selected`;
- diálogos com título e descrição, e o foco volta ao botão que abriu;
- mensagens em `role="status"` e erros em `role="alert"`;
- indicadores com texto (não só cor ou emoji);
- dicas acessíveis por teclado (o `tooltip` em botão de ajuda, não em texto solto);
- 375 px sem rolagem lateral (tabelas largas rolam dentro do próprio quadro).

## 6. Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/features/fiscal/**" "apps/web/src/app/(app)/fiscal/**" "apps/web/tests/fiscal/**"
```

**Relatório:** `.ai/handoffs/T-0090-codex.md`. Inclua:
- o que mudou, arquivo por arquivo;
- as decisões de interface (como as abas se comportam no celular, onde ficou o botão de salvar, a prévia ao vivo);
- os comandos, com o resultado;
- o que ficou para o Claude (E2E, revisão visual e o que faltar na fachada ou no mock).
