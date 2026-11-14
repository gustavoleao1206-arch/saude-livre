---
id: T-0010
titulo: Ajustes de tela e do mock da revisão final independente da Etapa 3 (M03/M04)
responsavel: codex
branch: feature/codex-T-0010-revisao-etapa3
worktree: ../saude-livre-worktrees/codex-T-0010
base: develop
prompt: .ai/prompts/codex/T-0010-revisao-final-etapa3.md
contrato: "@sl/contracts 0.4.4"
escopo: .ai/scope/T-0010.json
depende_de: [T-0009]
criada_em: 2026-11-13
concluida_em: 2026-11-13
revisao: .ai/reports/T-0010-review.md
---

# T-0010 — Ajustes da revisão final da Etapa 3

## Objetivo
1. **Aprovações:** o cartão mostra o que está sendo aprovado (achado ALTO da revisão funcional).
2. **Erros:** o `detail` dos erros aparece na tela.
3. **Cadeia de frio:** a leitura fora da faixa oferece o bloqueio por excursão.
4. **Mock:** a API fictícia em memória fica alinhada às regras que a API ganhou na revisão (commit `f26e7f0`).

Ver o prompt.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0010.json`.

## Histórico
- 2026-11-13: criada e iniciada (in-progress), depois da revisão final independente
- 2026-11-13: aprovada na rodada 1 e integrada
