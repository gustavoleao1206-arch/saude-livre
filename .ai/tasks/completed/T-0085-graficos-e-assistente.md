---
id: T-0085
titulo: Gráficos gerenciais e assistente sem IA do estoque
responsavel: codex
branch: feature/codex-T-0085-graficos-e-assistente
worktree: ../codex-T-0085
base: feature/claude-estoque-inteligente (contratos 0.55.0, ADR-0045 etapa 5)
prompt: .ai/prompts/codex/T-0085-graficos-e-assistente.md
contrato: 0.55.0 (`packages/contracts/src/stock-insights.ts`)
depende_de: [T-0083, T-0084]
criada_em: 2026-12-12
---

# T-0085 — Gráficos gerenciais e assistente sem IA (etapa 5 do ADR-0045)

## Objetivo

As seções 44 e 45 do pedido do proprietário (aprovadas em 12/12/2026, com condições): a página `/estoque/graficos`, com
os gráficos mês a mês do que o sistema já registra (cada um com a tabela, o rótulo para leitor de tela e o clique que
leva ao detalhe), e a página `/estoque/assistente`, com a lista fechada de perguntas e as respostas calculadas no
servidor, com a fonte, o período e a unidade. A API, a fachada e o mock estão prontos (c4577148).

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0085.json`.

## Critérios de aceite (resumo)

- Só leitura: nenhum botão que compre, transfira, ajuste, descarte ou mude preço.
- Gráficos: tabela junto, `role="img"` com rótulo, clique para o detalhe; custo só com `financial`; previsão marcada
  como estimativa, com o período e o método.
- Assistente: só a lista fechada, sem campo de texto; fonte, período e unidade em cada resposta; perguntas de custo só
  com `stock.costs.read`; aviso da decisão 4 sem botão nem promessa.
- 375, 768 e 1440 px sem rolagem lateral da página; claro e escuro; teclado e leitor de tela.
- `pnpm --filter @sl/web lint`, `typecheck`, `test` e `prettier` verdes.

## Histórico

- 2026-12-12 — criada (Claude), depois da aprovação dos gráficos e do assistente ("1 e 2")
- 2026-12-12 — em andamento (Claude): worktree criada da `feature/claude-estoque-inteligente` (8ca49dbe)
- 2026-12-12 — aprovada pelo Claude, com um ajuste do revisor (revisão em `.ai/reports/T-0085-review.md`), e integrada em `feature/claude-estoque-inteligente` (22ff0ec2)
