---
id: T-0015
titulo: Telas e mock da revisão independente da Etapa 4a (resumo de vendas, recibos, sangria, chave PIX e mensagens)
responsavel: codex
branch: feature/codex-T-0015-revisao-4a
worktree: ../saude-livre-worktrees/codex-T-0015
base: develop
prompt: .ai/prompts/codex/T-0015-revisao-4a.md
contrato: "@sl/contracts 0.5.3"
escopo: .ai/scope/T-0015.json
depende_de: [T-0013]
criada_em: 2026-11-14
concluida_em: 2026-11-14
revisao: .ai/reports/T-0015-review.md
---

# T-0015 — Telas e mock da revisão da 4a

## Objetivo
1. **Resumo de vendas** (tela nova): os seis agrupamentos do contrato 0.5.3, com o devolvido.
2. **Recibos:** só para quem vende; o de pagamento corrigido aparece como anulado.
3. **Caixa:** nota obrigatória na sangria e no suprimento; o valor recebido no cofre vai até o enviado; recontagem recusada com outro caixa aberto.
4. **Chave PIX:** os formatos aceitos.
5. **Aprovação do desconto:** a tabela mudou desde o pedido.
6. **Mock igual à API** em todas as regras da revisão.
7. **Testes** de cada ponto.

Achados em `.ai/reports/etapa4a-revisao.md`. Ver o prompt.

## Histórico
- 2026-11-14: criada e iniciada (in-progress)
- 2026-11-14: aprovada na rodada 1 e integrada
