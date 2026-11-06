# Status de desenvolvimento — SAÚDE LIVRE CRM

_Atualizado em 06/11/2026 pelo Claude._

## Etapa atual: 0 — Fundação · ✅ homologada pelo proprietário em 06/11/2026 (`develop` → `main`)

| Item | Status | Evidência |
|---|---|---|
| Diagnóstico inicial e aprovação da arquitetura | ✅ Concluído | `.ai/reports/DIAGNOSTICO_INICIAL.md`; aprovado pelo proprietário em 06/11/2026 |
| Ferramentas locais (Node 26.13 LTS, pnpm 12.15, Docker, gitleaks) | ✅ Concluído | — |
| Monorepo pnpm + políticas de cadeia de suprimentos | ✅ Concluído | `pnpm-workspace.yaml`, ADR-0002 |
| PostgreSQL 18.6 em Docker com papéis `sl_owner`/`sl_app`/`sl_readonly` | ✅ Concluído | `infra/docker/`, teste de papel em `apps/api/test/health.e2e.test.ts` |
| API NestJS 12 (health, helmet, throttler, logs com redação, Prisma 7, OpenAPI) | ✅ Concluído | `apps/api` |
| Contratos Zod → OpenAPI → cliente tipado | ✅ Concluído | `packages/contracts`, ADR-0003 |
| Web Next.js 16 (CSP com nonce, cabeçalhos, proxy de mesma origem, shadcn/ui) | ✅ Concluído | `apps/web`, ADR-0005 |
| Scripts, hooks, scope guard, CI | ✅ Concluído | `scripts/`, `.github/workflows/ci.yml` |
| Repositório privado no GitHub (`main` e `develop` enviadas) | ✅ Concluído | <https://github.com/gustavoleao1206-arch/saude-livre-crm> |
| Primeira CI completa no GitHub Actions (qualidade + E2E de produção + gitleaks) | ✅ Verde | execução 42250618751 (disparo manual) |
| T-0001 — Design system + App Shell (Codex, 2 rodadas) | ✅ Aprovado e integrado em `develop` | `.ai/reports/T-0001-review.md` |
| Piloto do protocolo Claude ↔ Codex (`codex exec` + worktree + scope guard) | ✅ Validado | ADR-0006; E2E roda fora do sandbox (o Claude executa na revisão) |

## Bloqueios e pendências

- Os eventos de push do GitHub não estão disparando a CI neste repositório (nenhum evento registrado; GitHub operacional em 06/11/2026). Contornado por `pnpm push`, que dispara a CI manualmente quando o push não gera execução.
- Decisões de negócio listadas em `ROADMAP.md`.

## Próxima etapa

Etapa 1 — Núcleo administrativo: análise, arquitetura e contratos (fases A–C) entregues para aprovação em `.ai/architecture/M01-nucleo-administrativo.md` e ADR-0008 (proposto). **Nenhuma implementação antes do aval do proprietário** sobre o escopo e as decisões da seção 5.
