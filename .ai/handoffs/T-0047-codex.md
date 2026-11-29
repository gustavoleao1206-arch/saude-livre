# T-0047 — Alertas da transferência na visão geral do estoque

## O que mudou

`alertHref` reconhece `stock_transfer` e gera `/estoque/transferencias/{entityId}`, com barra. Isso atende aos alertas `transfer_to_receive` e `transfer_discrepancy`. A renderização da tela permanece igual.

Foram adicionados três testes: dois casos parametrizados do destino de `alertHref` e um teste da visão geral renderizada, verificando a mensagem “Transferência a receber”, sua visibilidade e o link para o detalhe. Os dados são sintéticos e validados por `StockAlertSchema`.

## Arquivos

- `apps/web/src/features/stock/overview.tsx`: mapa da entidade e separador da URL.
- `apps/web/tests/stock/transfer-alerts.test.tsx`: cobertura dos dois alertas e da lista renderizada.
- `.ai/handoffs/T-0047-codex.md`: este relatório.

## Verificações

Leitura dos dois `AGENTS.md`, das políticas de escopo e do guia local de `next/link` antes da implementação.

| Comando | Resultado final / saída resumida |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, código 0; sem diagnósticos. |
| `pnpm --filter @sl/web typecheck` | Aprovado, código 0; tipos de rotas gerados, sem erros TypeScript. |
| `pnpm --filter @sl/web test` | Aprovado, código 0; 117 arquivos e 2.340 testes passaram, incluindo os três novos testes. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, código 0; `All matched files use Prettier code style!`. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado pelo sandbox, código 1: `listen EPERM: operation not permitted 0.0.0.0:3200`. O servidor não iniciou; os testes E2E não executaram. |
| `git diff --check` | Aprovado, código 0. |

A rodada inicial de `pnpm --filter @sl/web test -- tests/stock/transfer-alerts.test.tsx` executou a suíte completa e apontou falta do mock do roteador no novo teste; o primeiro typecheck também apontou `nextCursor` indevido na resposta simulada de alertas. Ambos foram corrigidos antes da rodada final aprovada. O Vitest emitiu aviso informativo sobre suporte nativo do Vite a caminhos do tsconfig; nenhuma configuração foi alterada.

## Solicitações ao Claude

- Executar `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` em ambiente que permita abrir a porta local.
- Nenhuma dependência nova ou ampliação de escopo necessária. Alterações deixadas na worktree, sem commit.
