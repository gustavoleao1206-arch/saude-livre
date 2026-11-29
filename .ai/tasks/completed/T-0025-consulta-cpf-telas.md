---
id: T-0025
titulo: Novo cadastro com o CPF e o nascimento primeiro e a consulta de CPF
responsavel: codex
branch: feature/codex-T-0025-consulta-cpf-telas
worktree: ../saude-livre-worktrees/codex-T-0025
base: develop
prompt: .ai/prompts/codex/T-0025-consulta-cpf-telas.md
contrato: "@sl/contracts 0.7.0+ (patients.ts: PatientCpfLookupRequest/Result)"
escopo: .ai/scope/T-0025.json
depende_de: [T-0024]
criada_em: 2026-11-22
---

# T-0025 — Consulta de CPF no novo cadastro

## Objetivo
Pedido do proprietário (21/11): "na tela de novo cadastro o cpf vem primeiro tendo em vista que os campos serão atualizados automaticamente". A API da consulta está pronta (ADR-0012), simulada até o contrato com o Serpro. Ver o prompt.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0025.json`.

## Histórico
- 2026-11-22 — criada (pending); o proprietário disse "continue".
- 2026-11-22 — aprovada na rodada 1 e mesclada no `develop` (`.ai/reports/T-0025-review.md`).
