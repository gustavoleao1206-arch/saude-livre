# T-0047 — Alertas da transferência na visão geral do estoque

## 0. Leitura obrigatória
`AGENTS.md`, que prevalece sobre este prompt. A tarefa é pequena: não mude nada além do pedido.

## 1. Identificação
Tarefa T-0047. Worktree `saude-livre-worktrees/codex-T-0047`, branch `feature/codex-T-0047-alertas-transferencia`, a partir da `feature/claude-m10-m14-m15-analise`. Revisor: Claude.

## 2. Objetivo
O contrato `@sl/contracts` (0.23.0, `stock.ts`) ganhou dois alertas do estoque, `transfer_to_receive` ("Transferência a receber") e `transfer_discrepancy` ("Transferência com diferença a resolver"), com a entidade nova `stock_transfer` em `StockAlert.entityType`. Hoje o `typecheck` do web falha em `apps/web/src/features/stock/overview.tsx`, na função `alertHref`, porque o mapa das entidades não tem `stock_transfer`.

## 3. O que fazer
- Em `alertHref` (`features/stock/overview.tsx`): `stock_transfer` leva a `/estoque/transferencias/{entityId}` (o detalhe que já existe, da T-0046), com a barra, como `supplier` e `receipt`, e não com `#`.
- Nada mais na tela: a lista dos alertas já mostra a mensagem pronta (sem pessoas) e o rótulo pelo `STOCK_ALERT_KIND_LABELS`.

## 4. Testes
Crie `apps/web/tests/stock/transfer-alerts.test.tsx`: `alertHref` com os dois alertas novos leva ao detalhe da transferência. Se for simples, renderize a lista de alertas com um alerta `transfer_to_receive` e confira o link e o texto.

## 5. Arquivos
Permitidos e proibidos: `.ai/scope/T-0047.json`. Sem dependência nova e sem `git commit`.

## 6. Comandos
```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

## 7. Relatório (`.ai/handoffs/T-0047-codex.md`)
O que mudou, os arquivos, os comandos com a saída resumida e as "Solicitações ao Claude".
