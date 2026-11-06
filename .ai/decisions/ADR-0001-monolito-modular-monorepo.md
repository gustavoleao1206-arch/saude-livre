# ADR-0001 — Monólito modular em monorepo (Next.js + NestJS)

- **Status:** aceito (proprietário aprovou em 06/11/2026)
- **Contexto:** domínio transacional (estoque, caixa, reservas, multiunidade), dois agentes com responsabilidades distintas (Claude: backend; Codex: frontend), integrações futuras (WhatsApp, NFS-e, RNDS, app móvel).
- **Decisão:** monorepo pnpm com `apps/web` (Next.js 16), `apps/api` (NestJS 12, REST + OpenAPI), `packages/contracts` (Zod) e `packages/config`. Monólito modular no backend; sem microsserviços.
- **Consequências:** fronteira física de arquivos entre agentes, verificável pelo scope guard; dois processos em execução (compensado pelo proxy de mesma origem `/api/*`); contratos versionados e tipados de ponta a ponta.
- **Alternativa descartada:** Next.js full-stack (como no CRM Gazeta) — mistura UI e regras de negócio nos mesmos diretórios e dificulta o isolamento do Codex.
