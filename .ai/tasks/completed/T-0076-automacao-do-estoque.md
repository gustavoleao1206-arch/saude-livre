---
id: T-0076
titulo: Automação do estoque — leitor de código, fila de XML, casamento da nota, reservas, saídas e códigos do fornecedor
responsavel: codex
branch: feature/codex-T-0076-automacao-do-estoque
worktree: ../codex-T-0076
base: feature/claude-estoque-inteligente (contratos 0.51.0, ADR-0045 etapa 2)
prompt: .ai/prompts/codex/T-0076-automacao-do-estoque.md
contrato: 0.51.0 (`packages/contracts/src/gs1.ts`, `packages/contracts/src/stock-automation.ts`; item do recebimento com `supplierCode`, `gtin`, `ncm`, `cfop` e `holdReason` por lote)
depende_de: [T-0075]
criada_em: 2026-12-08
---

# T-0076 — Automação operacional do estoque (etapa 2 do ADR-0045)

## Objetivo

A etapa 2 do pedido do proprietário (08/12/2026, "Sim, etapa 2"). A API, a fachada e o mock estão prontos (`scan`,
`matchReceiptItems`, `supplierCodes`, `removeSupplierCode`, `reservations`, `outflows` e `detectProductCodes`). Faltam
as telas:
- o **leitor de código** (leitor USB/Bluetooth no campo; foto no celular) no recebimento, na aplicação, no inventário,
  na transferência e na consulta dos lotes;
- a **fila de vários XML** e o **casamento automático** dos itens da nota (código do fornecedor, GTIN, registro ANVISA),
  com o aviso de conflito e a **retenção por lote** na conferência;
- a **central de reservas** (`/estoque/reservas`) e a de **saídas** (`/estoque/saidas`);
- a **gestão dos códigos do fornecedor** (`/estoque/codigos-do-fornecedor`);
- o bloqueio **"Vencido, aguardando descarte"** (origem `expired`) mostrado como só descarte.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0076.json`.

## Critérios de aceite (resumo)

- A leitura é **sugestão**: nada é lançado, aplicado, contado ou transferido só por ela; sempre há a confirmação.
- Nunca escolher a apresentação pelo nome: o nome só sugere. Conflito mostrado com as duas opções.
- No inventário cego, a leitura **não revela** o saldo (sem `stock.scan` ali).
- Reservas: só leitura, com link para `/agendamentos/<id>`; o nome do paciente só quando vier da API.
- Saídas: custo só com `financial`; totais do período; estornos de aplicação à parte.
- 375, 768 e 1440 px sem rolagem lateral da página; claro e escuro; teclado e leitor de tela.
- `pnpm --filter @sl/web lint`, `typecheck`, `test` e `prettier` verdes.

## Histórico

- 2026-12-08 — criada (pending)
- 2026-12-08 — em andamento (Codex)
- 2026-12-08 — concluída: revisada e aprovada pelo Claude (parecer em .ai/reports/T-0076-review.md), merge na feature/claude-estoque-inteligente
