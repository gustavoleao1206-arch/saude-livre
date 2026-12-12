# T-0083 — Central de alertas, regras, rotinas, relatórios programados e resumo do dia

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0083.json`. **Outra tarefa do Codex (T-0084: histórico das movimentações,
  `/estoque/historico`) corre ao mesmo tempo**: não toque em `features/stock/audit/**` nem em
  `app/(app)/estoque/historico/**`. Você põe o link "Histórico" na navegação; a página é da T-0084.
- **Contratos 0.55.0.** Leia `packages/contracts/src/stock-management.ts` e as partes novas de `stock.ts` (procure por
  `0.55.0`: as prioridades `STOCK_ALERT_PRIORITIES`/`STOCK_ALERT_PRIORITY_LABELS`, `priority`, `key` e `vaccineId` no
  alerta e os nove tipos novos); importe de `@sl/contracts`, não edite.
- Leia a seção "Decisão (etapa 5: inteligência gerencial…)" de `.ai/decisions/ADR-0045-central-inteligente-do-estoque.md`
  (itens 1 a 3) e a entrada 0.55.0 de `.ai/contracts/CHANGELOG.md`.

## O pedido

O proprietário aprovou a etapa 5 do estoque em 12/12/2026: inteligência gerencial. Esta tarefa cobre a central de
alertas com prioridades e regras, as rotinas automáticas com o registro das execuções, os relatórios programados e o
resumo gerencial do dia. O princípio da etapa: **a automação avisa, conta e guarda; quem decide é uma pessoa**.
- Nenhuma tela faz movimento de estoque, compra, preço ou descarte por conta própria. "Reprocessar" só roda a
  contagem do período de novo.
- **Nada é enviado** (sem e-mail, WhatsApp ou SMS: o canal é decisão do proprietário). Não crie botão de enviar nem
  texto que prometa envio. Os relatórios ficam no sistema, para ver, imprimir ou baixar.
- Nada de botão que não faz nada, indicador fictício ou integração simulada.

**Tudo vem da API** pela fachada (o mock responde nos testes).

## O que já está pronto (do Claude), na fachada `useStock().stock` (`features/stock/data.ts`)

- **`alerts({ unitId? })`** (já existia) → cada `C.StockAlert` agora tem **`priority`** (`critical`, `high`, `medium`,
  `info`; rótulos em `C.STOCK_ALERT_PRIORITY_LABELS`), **`key`** (única na lista; use como `key` do React) e
  **`vaccineId`** opcional (nos alertas por vacina). A lista já vem ordenada (prioridade, depois o vencimento) e sem
  duplicata. `severity` continua e é derivada da prioridade.
- **`alertRules()`** → `C.StockAlertRuleList`: `items` (um por tipo, na ordem do catálogo; os de custo só com
  `stock.costs.read`) e `canManage` (`stock.settings.manage` na rede). Cada regra: `kind`, `label`, `enabled`,
  `enabledEditable`, `priority`, `defaultPriority`, `customPriority`, `threshold` (o valor em uso) e `thresholdDef`
  (`unit` `days`/`percent`, `label`, `min`, `max`, `default`, ou `null`), `locked`, `notificationRoutine` (o interruptor
  fica em Configurações → Rotinas de avisos, `/configuracoes/avisos`), `costs`, `updatedAt`, `updatedBy`.
- **`updateAlertRule(kind, { enabled, priority, threshold })`** → `C.StockAlertRule`. `priority: null` = a padrão;
  `threshold: null` = o padrão. A regra do formulário: `C.StockAlertRuleUpdateSchema` e
  `C.stockAlertRuleProblem(kind, input)`. Erros: `stock.alert_rule_locked` (409, os travados),
  `validation_failed` (`threshold` fora da faixa; `enabled` nos que têm o interruptor nos avisos), `access.forbidden`.
- **`routines()`** → `C.StockRoutineList`: `items` (as 12 rotinas de `C.STOCK_ROUTINES`), `timezone` e `canManage`.
  Cada uma: `routine`, `label`, `cadence` (`daily`, `weekly`, `monthly`), `description`, `currentPeriodKey`
  (`2026-12-15`, `2026-W51` ou `2026-11`), `due` (já pode rodar), `lastRun` (`C.StockRoutineRun` ou `null`),
  `lastSuccessAt`, `canReprocess`.
- **`routineRuns({ routine?, cursor?, limit? })`** → `C.StockRoutineRunPage` (as mais novas primeiro). Cada execução:
  `routine`, `periodKey`, `periodFrom`, `periodTo`, `attempt`, `status` (rótulos em `C.STOCK_ROUTINE_RUN_STATUS_LABELS`),
  `startedAt`, `finishedAt`, `nextAttemptAt` (a próxima tentativa automática, depois de uma falha), `errorCode` (código
  técnico, sem dado pessoal), `requestedBy` (nome de quem reprocessou; vazio = automática), `totals` e `units` (as
  contagens; rótulos em `C.STOCK_ROUTINE_COUNT_LABELS`) e `reportId` (o relatório que a execução gerou).
- **`runRoutine(routine)`** (gestor da rede; auditado) → a execução já terminada (concluída ou falha). Erros (409):
  `stock.routine_not_due`, `stock.routine_done`, `stock.routine_running`; `access.forbidden`.
- **`dailySummary({ unitId? })`** → `C.StockDailySummary`: `date` e `generatedAt` (nulos antes da primeira rotina do
  dia), `text` (a frase pronta), `items` (`key`, `label`, `value`, `routine`; ordem de `C.STOCK_DAILY_SUMMARY_ITEMS`) e
  `missing` (as rotinas do dia que ainda não rodaram). Sem `unitId` = as unidades que a pessoa lê.
- **`scheduledReports({ kind?, cursor?, limit? })`** → `C.StockScheduledReportPage` (resumos: `kind`, `label`,
  `periodKey`, `periodFrom`, `periodTo`, `generatedAt`, `rowCount`). Tipos e rótulos: `C.STOCK_SCHEDULED_REPORT_KINDS`,
  `C.STOCK_SCHEDULED_REPORT_CATALOG` (`label`, `costsRequired`).
- **`scheduledReport(id)`** → `C.StockScheduledReport`: o resumo mais `company` (nome da rede), `columns` (`key`,
  `label`, `type` `text`/`integer`/`money`/`percent`/`date`, `cost`), `rows` (objetos por `key`), `totals` (ou
  `null`), `costsHidden`, `unitsHidden` e `notes`. Dinheiro vem como texto decimal ("1234.50": use `formatMoney`),
  percentual como número (12.5), data ISO. Erros: `resource.not_found`.
- **`exportScheduledReport(id)`** (`reports.export`; auditado e limitado por hora) → `{ blob, fileName }`: baixe como
  arquivo (como os relatórios do M12). Erro de limite: `report.export_limit_reached` (mostre o texto do problema).

## O que fazer

### 1. Navegação (`features/stock/shared.tsx`)

- "Visão": depois de "Visão geral", **"Alertas"** (`/alertas`).
- "Controle": no fim, **"Histórico"** (`/historico`; a página é da T-0084).
- "Resultados": no fim, **"Relatórios programados"** (`/relatorios-programados`).
- "Configurações": no fim, **"Regras dos alertas"** (`/alertas/regras`) e **"Rotinas automáticas"** (`/rotinas`).
- Todos com `stock.read`. Mantenha o comportamento do celular e a marcação da página atual (a de `/alertas/regras` não
  pode marcar "Alertas" também).

### 2. Central de alertas (`/estoque/alertas`; componentes em `features/stock/management/`)

- **Filtros:** unidade (a ativa, uma das que a pessoa vê ou "Todas as unidades"), prioridade e tipo. Os filtros de
  prioridade e tipo são da tela (a API devolve a lista inteira da unidade).
- **Contadores por prioridade** no topo (crítico, alto, médio, informativo), que também filtram.
- **Lista agrupada por prioridade**: selo da prioridade com texto, a mensagem, a unidade, a data (`dueOn`) e o link
  para a tela que resolve (`alertHref`). Vazio: "Nenhum alerta com estes filtros".
- Um link "Regras dos alertas" no cabeçalho.

### 3. Regras dos alertas (`/estoque/alertas/regras`)

- Tabela (cartões no celular): tipo, prioridade (selo; "padrão" ou "personalizada"), ligado, limite (o rótulo do
  `thresholdDef` com a unidade: "45 dias", "10 %"), quem mudou e quando.
- **Travados** (`locked`): selo "Travado" e a explicação "Segurança sanitária e integridade do saldo: não desliga nem
  muda de prioridade". Sem edição.
- **`notificationRoutine`**: o interruptor não aparece; mostre "Liga e desliga em Configurações → Rotinas de avisos"
  com o link `/configuracoes/avisos`. A prioridade pode mudar.
- **Editar** (só com `canManage`): diálogo com "Ligado" (só se `enabledEditable`), prioridade ("Padrão (Alto)" =
  `null`, ou uma das quatro) e limite (vazio = o padrão; mostre a faixa `min`–`max`). Valide com o contrato antes de
  enviar; mostre os erros da API pelo campo. **Desligar pede confirmação**: "Os alertas deste tipo deixam de aparecer
  na central e no painel do estoque."
- Sem `canManage`: só leitura, com "Só o gestor da rede muda as regras".

### 4. Rotinas automáticas (`/estoque/rotinas`)

- Explique no topo: "As rotinas rodam sozinhas a cada 15 minutos: as diárias a partir das 6h, a semanal na
  segunda-feira e as mensais no dia 1 (horário de {timezone}). Elas contam e guardam; não movimentam estoque, não
  compram e não enviam nada."
- **Lista agrupada por frequência** (diárias, semanal, mensais): nome, descrição, o período atual (data dd/mm/aaaa,
  "Semana 51 de 2026" ou "Novembro de 2026"), a última execução (situação com selo e texto, tentativa, início e fim,
  quem reprocessou ou "Automática"), as contagens (`totals` com os rótulos do contrato; por unidade num detalhe que
  abre), o link para o relatório quando houver `reportId`.
  - Falha: "Falhou (código {errorCode})" e, com `nextAttemptAt`, "Nova tentativa automática às HH:MM". Depois da
    terceira tentativa, "Use Reprocessar".
  - `due` falso: "Ainda não é hora: roda a partir das 6h".
- **Reprocessar** (só com `canManage` e `canReprocess`): confirmação ("Roda agora o período {período}. Não movimenta
  estoque, não compra e não envia nada.") e o resultado em `aria-live` (concluída ou falhou com o código). Os 409 pelo
  texto do problema.
- **Execuções**: lista paginada com o filtro da rotina (as mesmas informações).

### 5. Relatórios programados (`/estoque/relatorios-programados` e `/estoque/relatorios-programados/[id]`)

- **Lista** paginada com o filtro do tipo: nome, período (de/até), gerado em, linhas e "Abrir". Vazio: "Nenhum
  relatório ainda: o semanal sai na segunda-feira e os mensais no dia 1, a partir das 6h."
- **Detalhe**: cabeçalho (rede, nome, período, gerado em), a tabela pelas `columns` (formatação por `type`; números à
  direita; o que veio nulo fica "—"), a linha "Total" quando houver `totals`, as `notes`, e os avisos:
  - `costsHidden`: "As colunas de custo não aparecem porque você não tem acesso aos custos."
  - `unitsHidden`: "Algumas unidades ficaram de fora porque você não tem acesso a elas."
- **Imprimir** (`window.print`, como os outros relatórios: sem navegação, cabeçalho com a rede, o período e a data da
  geração) e **Baixar CSV** (só com `reports.export` em alguma unidade; o arquivo como download). Explique: "O CSV abre
  no Excel."

### 6. Resumo do dia e prioridade no painel (`features/stock/center/dashboard.tsx`)

- Um cartão **"Resumo do dia"** no topo da visão geral, com `dailySummary` pela unidade do filtro do painel (ou todas):
  a frase (`text`), os números (`items`, com links: estoque crítico → `/estoque/atual`, vencimentos →
  `/estoque/lotes`, compras → `/compras/sugestao`, transferências → `/estoque/transferencias`, ruptura →
  `/estoque/atual`, integridade → `/estoque/rotinas`), "Atualizado às HH:MM" e, com `missing`, "Ainda não rodaram hoje:
  …" (os nomes de `C.STOCK_ROUTINE_CATALOG`). Sem `date`: "O resumo do dia sai depois das 6h, quando as rotinas
  rodarem." Link "Rotinas automáticas".
- Na seção "Alertas" do painel: o selo passa a ser o da **prioridade** (texto de `C.STOCK_ALERT_PRIORITY_LABELS`), a
  `key` vira a chave do React, e um link "Ver todos os alertas" (`/estoque/alertas`).

### 7. Link do alerta e da central de avisos

- `features/stock/center/alert-href.ts`: aceite só o que precisa
  (`Pick<C.StockAlert, "kind" | "entityType" | "entityId"> & { vaccineId?: string | null }`) e, para
  `entityType === "vaccine"`, use `vaccineId ?? entityId`. Os nove tipos novos usam entidades que o link já conhece:
  estoque zerado, ruptura, acima do máximo, pacotes sem cobertura, sem movimentação e margem abaixo da meta →
  `vaccine`; reservas inconsistentes → `balance`; compra atrasada → `purchase_order`; aumento do custo de compra →
  `receipt`. Cubra cada um no teste do link.
- `features/notifications/items.tsx` monta o alerta sem `priority` e `key` e hoje **não compila**: com a nova
  assinatura, passe só `kind`, `entityType` e `entityId`.
- `tests/stock/transfer-alerts.test.tsx` cria alertas sem `priority` e `key` (o esquema 0.55.0 recusa): complete os
  dados do teste.

## Estados, permissões e formatação

- **Carregando:** esqueleto. **Erro:** `ErrorState` com "Tentar de novo". **Sem permissão:** a mensagem da página.
- Números pt-BR, dinheiro com `formatMoney`, percentuais com 1 casa, datas dd/mm/aaaa e horas HH:MM no fuso da unidade
  (as rotinas no `timezone` da lista). O que veio nulo fica "—".
- Os códigos de erro das rotinas são técnicos: mostre-os como estão, sem inventar explicação além das do contrato.
- **Dados pessoais:** não há nenhum nestas telas; nada em URL, `console` ou storage além dos filtros.

## Acessibilidade e responsividade

- Teclado em tudo; selos com texto (não só cor); diálogos com foco preso e Esc; o resultado de Reprocessar e do
  download em `aria-live`.
- **375, 768 e 1440 px sem rolagem lateral da página.** Tabelas rolam no próprio contêiner (`tabIndex=0` e rótulo) ou
  viram cartões no celular. Claro e escuro. A impressão sem cores de fundo.

## Arquivos

- **Permitidos:** os de `.ai/scope/T-0083.json` (`allowed`).
- **Proibidos:** as fachadas, `features/stock/audit/**`, `app/(app)/estoque/historico/**`, vendas, agenda, os mocks,
  `src/lib`, `src/test`, `components/ui`, `public`, `e2e`, `tests/api`, os testes de mock (`*-mock.test.ts`) e
  `packages`.
- Se precisar de algo da API ou do mock, escreva em "Pedidos ao Claude" no handoff e siga com o que existe.

## Testes

Testes de tela (com o mock da fachada) em `tests/stock/management-*.test.tsx`; ajuste `center-screens.test.tsx`,
`transfer-alerts.test.tsx` e `tests/notifications/screens.test.tsx` se as mudanças os quebrarem. O mock já tem as
regras (o teste `tests/stock/management-mock.test.ts` mostra a massa e o relógio). Cubra pelo menos:
- a navegação: os cinco links novos e a marcação da página atual;
- a central: contadores, filtros por prioridade e tipo, o agrupamento, o vazio e o link;
- as regras: travado sem edição, o interruptor dos avisos com o link, editar e salvar a prioridade, o limite fora da
  faixa, a confirmação ao desligar e a leitura sem `canManage`;
- as rotinas: a lista, reprocessar (com a confirmação e o resultado), `stock.routine_done`, a falha com a próxima
  tentativa e a leitura sem `canManage`;
- os relatórios: a lista, o vazio, o detalhe com o total, os custos escondidos para quem não vê custos e o CSV (com e
  sem `reports.export`);
- o resumo do dia: antes das rotinas, depois delas e com `missing`;
- que não há botão de enviar.

Os testes ponta a ponta (`e2e/**`) são do Claude.

## Verificação (rode e cole a saída no handoff)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check apps/web
```

## Entrega

Escreva `.ai/handoffs/T-0083-codex.md` com:
- o que mudou, por arquivo (e os arquivos novos);
- como cada tela trata as permissões (`canManage`, custos, `reports.export`);
- a saída da verificação;
- "Pedidos ao Claude" e dúvidas, se houver.
