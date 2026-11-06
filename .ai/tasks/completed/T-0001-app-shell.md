---
id: T-0001
titulo: Design System base e App Shell
responsavel: codex
branch: feature/codex-T-0001-app-shell
worktree: ../saude-livre-worktrees/codex-T-0001
base: develop
prompt: .ai/prompts/codex/T-0001-app-shell.md
contrato: "@sl/contracts 0.1.0 (session.ts, permissions.ts)"
depende_de: []
criada_em: 2026-11-06
---

# T-0001 — Design System base e App Shell

## Objetivo
Tokens claro/escuro, componentes reutilizáveis, App Shell (sidebar recolhível, seletor de unidade, busca global, notificações, tema, menu do usuário), Dashboard de demonstração e vitrine `/dev/design-system`, tudo com mocks tipados.

## Arquivos reservados (trava)
Escopo de `.ai/scope/codex.json` em `apps/web` (o Claude não edita esses caminhos enquanto a tarefa estiver em andamento).

## Critérios de aceite
Ver seção 13 do prompt.

## Histórico
- 2026-11-06 — criada e iniciada (piloto do protocolo `codex exec`, ADR-0006)
- 2026-11-06 — rodada 1: correções solicitadas (4 itens)
- 2026-11-06 — rodada 2: aprovada e integrada em develop
