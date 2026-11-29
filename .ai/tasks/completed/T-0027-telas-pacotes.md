---
id: T-0027
titulo: Telas do M09 — catálogo de pacotes com versões, termo do pacote, o pacote no preço e na venda, doses do pacote, troca de vacina e cancelamento com a devolução do P4
responsavel: codex
branch: feature/codex-T-0027-telas-pacotes
worktree: ../saude-livre-worktrees/codex-T-0027
base: develop
prompt: .ai/prompts/codex/T-0027-telas-pacotes.md
contrato: "@sl/contracts 0.14.2 (packages.ts; sales.ts: item package, SaleItem.package, DoseEntitlement.package, SalePackageSwapRequest, package_swap, alertas)"
escopo: .ai/scope/T-0027.json
depende_de: []
criada_em: 2026-11-27
---

# T-0027 — Telas dos pacotes de vacinação (M09)

## Objetivo
O proprietário aprovou P1 a P7 e P9 em 22/11/2026. A API do M09 está pronta (C-18 e C-19; ADR-0016; `.ai/architecture/M09-pacotes.md`, seção 3). Ver o prompt.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0027.json`.

## Histórico
- 2026-11-27 — criada (pending), com a fachada `features/packages/data.ts`; retomada pedida pelo Luis via Arnon ("Continue com trabalho retorne as atividades e a construção do site do CRM saúde Livre").
- 2026-11-27 — em andamento (in-progress): a C-19 foi conferida pela sessão principal, que mandou seguir; worktree `../saude-livre-worktrees/codex-T-0027` a partir do `develop` (16836c5).
- 2026-11-27 — rodada 1 entregue (058f651, na branch); revisão: telas aprovadas, mas a troca de vacina lia o catálogo do estoque (`stock.read`), que a Recepção e o Caixa não têm → leitura nova `package-swap-options` (contratos 0.14.3, de6cde9) e rodada 2 (`T-0027-r2`). A rota `pacotes` na lista de sessão e a API fictícia dos E2E ficam com o Claude, na integração.
- 2026-11-27 — rodada 2 entregue; **aprovada** (`.ai/reports/T-0027-review.md`): commit `5a0c621`, merge `674d331`; a rota `pacotes` na lista de sessão, a API fictícia e os E2E do Claude no commit seguinte.
