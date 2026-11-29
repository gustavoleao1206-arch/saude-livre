---
id: T-0048
titulo: Telas do emissor nacional da NFS-e (certificado A1, configuração nacional por CNPJ e o motivo do cancelamento)
responsavel: codex
branch: feature/codex-T-0048-telas-emissor-nacional
worktree: ../codex-T-0048
base: feature/claude-nfse-b@021c18c
prompt: .ai/prompts/codex/T-0048-telas-emissor-nacional.md
contrato: "0.24.0 (C-21b) + C-21c: FiscalNationalSettings, FiscalCertificate*, reasonCode, fiscal.cancel_rejected"
escopo: .ai/scope/T-0048.json
depende_de: [C-21a, C-21b, C-21c]
criada_em: 2026-11-29
---

# T-0048 — Telas do emissor nacional da NFS-e

## Objetivo
O envio, a troca e a remoção do certificado A1 por CNPJ; a configuração do emissor nacional (ambiente, NBS, série e
número da DPS, tributos aproximados, IBS e CBS); o motivo nacional e a recusa da Sefin no cancelamento (ADR-0020).

## Arquivos reservados (trava)
`apps/web/src/app/(app)/fiscal/**`, `apps/web/src/features/fiscal/**` (menos `data.ts`), `apps/web/src/mocks/fiscal/**`,
`apps/web/tests/fiscal/**`.

## Critérios de aceite (resumo)
O A1 entra e sai sem ficar no navegador; o emissor nacional se configura com os erros da API nos campos; o
cancelamento leva o motivo nacional e mostra a recusa; acessível, 768 px, português; lint, tipos, testes e prettier.

## Histórico
- 2026-11-29 — criada (pending), base com a fachada do certificado e os stubs do mock (Claude)
- 2026-11-29 — in-progress: worktree ../codex-T-0048 criada da feature/claude-nfse-b@021c18c; Codex em execução
- 2026-11-29 — aprovada na rodada 1 (`.ai/reports/T-0048-review.md`), commit 5e68cde, junta na feature/claude-nfse-b (2fbe8e7)
