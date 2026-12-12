# T-0084 — Histórico das movimentações do estoque (saldo anterior e posterior)

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0084.json`. **Outra tarefa do Codex (T-0083: alertas, regras, rotinas, relatórios
  programados e resumo do dia) corre ao mesmo tempo** e é dona da navegação (`features/stock/shared.tsx`): ela põe o
  link "Histórico" para `/estoque/historico`. Não toque em `shared.tsx`, `features/stock/management/**`,
  `features/stock/center/**` nem `features/notifications/**`.
- **Contratos 0.55.0.** Leia a parte "histórico das movimentações" de `packages/contracts/src/stock-management.ts`
  (`StockAuditMovementQuerySchema`, `StockAuditMovementSchema`, `STOCK_AUDIT_DOCUMENT_TYPES` e os rótulos,
  `STOCK_AUDIT_MAX_DAYS`, `STOCK_AUDIT_EXPORT_MAX_ROWS`); importe de `@sl/contracts`, não edite.
- Leia a seção "Decisão (etapa 5: inteligência gerencial…)" de `.ai/decisions/ADR-0045-central-inteligente-do-estoque.md`
  (item 4) e a entrada 0.55.0 de `.ai/contracts/CHANGELOG.md`.

## O pedido

O proprietário aprovou a etapa 5 do estoque em 12/12/2026. O pedido (seção 47) pede um histórico completo das
movimentações com data e hora, usuário, unidade, tipo, produto, lote, quantidade, **saldo anterior, saldo posterior**,
documento relacionado, justificativa e responsável pela autorização. É uma tela de **consulta e auditoria**: só lê.
- Nada de botão que mude o estoque; nenhum estorno daqui (o estorno continua nas telas de cada operação).
- O documento ligado nunca traz o nome da pessoa vacinada (a API já não manda).

**Tudo vem da API** pela fachada (o mock responde nos testes).

## O que já está pronto (do Claude), na fachada `useStock().stock` (`features/stock/data.ts`)

- **`auditMovements({ unitId?, vaccineId?, lotId?, kind?, recordedBy?, from?, to?, cursor?, limit? })`** →
  `C.StockAuditMovementPage` (os mais novos primeiro). Sem `unitId` = todas as unidades em que a pessoa lê o estoque.
  Sem datas = os últimos 30 dias. Período de até `C.STOCK_AUDIT_MAX_DAYS` (366) dias, pelo dia da unidade.
  `recordedBy: "system"` = só as rotinas do sistema. Cada movimento:
  - `recordedAt`, `unitName`, `kind` (rótulos em `C.STOCK_MOVEMENT_KIND_LABELS`), `vaccineName`, `tradeName`,
    `lotNumber`, `expiresOn`;
  - as variações `onHandDelta`, `reservedDelta`, `blockedDelta`;
  - **`before` e `after`**: o saldo do lote na unidade antes e depois (`onHand` físico, `reserved`, `blocked`,
    `available`);
  - `document` (`type`, `id`, `label`; tipos e rótulos em `C.STOCK_AUDIT_DOCUMENT_TYPES` e
    `C.STOCK_AUDIT_DOCUMENT_TYPE_LABELS`) ou `null`;
  - `reason`, `note`;
  - `recordedBy` (`{ id, name }`; `null` = "Sistema") e `authorizedBy` (`{ id, name }` ou `null`);
  - `reversesId` (este movimento estorna outro) e `reversedById` (este foi estornado por outro).
  - Erros: `validation_failed` (`from` depois de `to`, período longo demais, unidade sem leitura).
- **`exportAuditMovements(mesmos filtros)`** (`reports.export`; até 20 mil linhas; auditado e limitado por hora) →
  `{ blob, fileName }`: baixe como arquivo. Erro de limite: `report.export_limit_reached`.
- Para os filtros: as vacinas pelo catálogo (`catalog.listVaccines`, como em `features/stock/operations.tsx`) e os
  lotes por `balances({ unitId, includeEmpty: "true" })`, como a tela de movimentos
  (`features/stock/center/movements.tsx`; os dois só leitura para você).

## O que fazer

### 1. Página `/estoque/historico` (componentes em `features/stock/audit/`)

- Título "Histórico das movimentações" e a explicação: "Cada movimento do estoque com o saldo do lote antes e depois.
  Os lançamentos não se apagam: correções aparecem como estorno."
- **Filtros:** unidade (a ativa, uma das que a pessoa vê ou "Todas as unidades"), período (de/até; padrão: os últimos
  30 dias no fuso da unidade; avise o limite de 366 dias antes de enviar), tipo do movimento, vacina, lote (da unidade
  escolhida) e "Registrado por" (todos, só o sistema). Filtros na URL só com ids e datas (nada de nome).
- **Tabela** (cartões no celular), uma linha por movimento: data e hora, unidade, tipo (selo com texto), vacina e lote
  (com a validade), quantidade (com sinal: +10, −2; e as de reserva e bloqueio quando houver), **saldo anterior → saldo
  posterior** (físico; e o disponível), documento (o `label`, com link quando a tela existir: nota →
  `/estoque/recebimentos/{id}`, transferência → `/estoque/transferencias/{id}`, inventário → `/estoque/inventarios`,
  bloqueio → `/estoque/bloqueios/{id}`, pedido → `/estoque/aprovacoes`, descarte → `/estoque/descartes`; aplicação sem
  link), justificativa (motivo e observação), quem registrou ("Sistema" quando `null`) e quem autorizou.
- **Estorno nos dois sentidos:** "Estorna o movimento de dd/mm HH:MM" (`reversesId`) e "Estornado" (`reversedById`),
  ligando as duas linhas quando ambas estão na página (âncora pelo id).
- **Detalhe** de uma linha (painel ou linha expandida) com todos os campos, incluindo reservado e bloqueado antes e
  depois.
- Paginação por cursor ("Carregar mais"), com a contagem do que está na tela.
- **Baixar CSV** (só com `reports.export` em alguma unidade): os mesmos filtros; avise que vão até 20 mil linhas e que o
  download fica registrado na auditoria.
- **Imprimir** (`window.print`, sem navegação; cabeçalho com a unidade, o período e a data da geração).
- Vazio: "Nenhum movimento com estes filtros".

## Estados, permissões e formatação

- **Carregando:** esqueleto. **Erro:** `ErrorState` com "Tentar de novo"; os erros de validação junto do filtro.
  **Sem permissão:** a mensagem da página (`stock.read`).
- Números pt-BR, datas dd/mm/aaaa e horas HH:MM no fuso da unidade do movimento. O que veio nulo fica "—".
- **Dados pessoais:** só os nomes de quem registrou e autorizou (equipe), como a API manda; nada em `console` ou
  storage.

## Acessibilidade e responsividade

- Teclado em tudo; selos com texto; a tabela com cabeçalhos certos (`scope`), legenda e o "antes → depois" lido por
  extenso no leitor de tela ("saldo físico de 10 para 8").
- **375, 768 e 1440 px sem rolagem lateral da página.** Tabela rola no próprio contêiner (`tabIndex=0` e rótulo) ou
  vira cartões no celular. Claro e escuro. A impressão sem cores de fundo.

## Arquivos

- **Permitidos:** os de `.ai/scope/T-0084.json` (`allowed`).
- **Proibidos:** as fachadas, `shared.tsx`, `features/stock/management/**`, `features/stock/center/**`,
  `features/notifications/**`, vendas, agenda, os mocks, `src/lib`, `src/test`, `components/ui`, `public`, `e2e`,
  `tests/api`, os testes de mock e `packages`.
- Se precisar de algo da API ou do mock, escreva em "Pedidos ao Claude" no handoff e siga com o que existe.

## Testes

Testes de tela (com o mock da fachada) em `tests/stock/audit-*.test.tsx`. O mock já tem as regras (o teste
`tests/stock/management-mock.test.ts` mostra a massa e o relógio). Cubra pelo menos:
- a lista com o saldo antes e depois, o documento com e sem link, "Sistema" e quem autorizou;
- os filtros (unidade, período, tipo, vacina, lote, sistema), o período invertido e o longo demais;
- o estorno nos dois sentidos;
- a paginação;
- o CSV com e sem `reports.export`;
- o vazio e o erro;
- que não há botão que mude o estoque.

Os testes ponta a ponta (`e2e/**`) são do Claude.

## Verificação (rode e cole a saída no handoff)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check apps/web
```

O `typecheck` pode acusar um erro em `features/notifications/items.tsx` (o alerta sem `priority` e `key`): ele é da
T-0083; não corrija, só registre no handoff. O mesmo vale para `tests/stock/transfer-alerts.test.tsx` no `test`.

## Entrega

Escreva `.ai/handoffs/T-0084-codex.md` com:
- o que mudou, por arquivo (e os arquivos novos);
- como a tela trata as permissões (`stock.read`, `reports.export`) e o estorno;
- a saída da verificação;
- "Pedidos ao Claude" e dúvidas, se houver.
