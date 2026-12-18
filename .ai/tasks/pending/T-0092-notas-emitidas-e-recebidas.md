---
id: T-0092
titulo: Notas emitidas e recebidas no Ambiente Nacional
responsavel: codex
branch: feature/codex-T-0092-notas-emitidas-e-recebidas
worktree: ../codex-T-0092
base: feature/claude-nfse-distribuicao-adn (contratos 0.62.0, ADR-0050)
prompt: .ai/prompts/codex/T-0092-notas-emitidas-e-recebidas.md
contrato: 0.62.0 (`fiscal-distribution.ts`)
depende_de: []
criada_em: 2026-12-18
---

# T-0092 — Notas emitidas e recebidas no Ambiente Nacional

## Objetivo

Pedido do proprietário em 18/12/2026: "Faça a integração com o NFSe da saude livre serraria buscando as notas emitidas e
recebidas". A API busca as notas no Ambiente Nacional (ADR-0050); a tela liga a busca por CNPJ, mostra a situação dela, os
totais do mês, a lista e o detalhe com o XML.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0092.json`.

## Critérios de aceite (resumo)

- Página "Notas emitidas e recebidas", com o atalho na navegação do Fiscal, só para vínculo de rede com `fiscal.read`.
- Situação da busca em texto, ligar e desligar com confirmação (só `fiscal.settings.manage`), "Buscar agora".
- Totais do mês de emitidas e recebidas; lista com filtros; detalhe com eventos e o XML.
- CPF só mascarado; nenhum nome em URL; responsivo a 375 px; acessível; testes de componente.

## Histórico
- 2026-12-18 — criada e em andamento (in-progress), worktree ../codex-T-0092, base feature/claude-nfse-distribuicao-adn
- 2026-12-18 — **parada** e de volta a pending: o Codex respondeu que o limite de uso da conta acabou até 24/12/2026, 4h40
  (sem compra de créditos: serviço pago). Nada foi feito na worktree `codex-T-0092`, que fica limpa para a retomada
  (mover para `in-progress/` e `pnpm codex:task T-0092`). Quem faz a tela antes disso é decisão do proprietário.
