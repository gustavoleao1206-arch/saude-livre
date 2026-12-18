# ADR-0051 — Desenvolvimento só com o Claude Code

- **Status:** aceito (18/12/2026).
- **Substitui:** ADR-0006 (protocolo Claude ↔ Codex). Ajusta o contexto do ADR-0001, que supunha dois agentes; a arquitetura não muda.
- **Pedido do proprietário (18/12/2026):** "quero que as instrucoes que foram criadas para trabalhar em conjunto com o Codex sejam retiradas desse projeto e vamos prosseguir utilizando o Claude Code".

## Decisão

O Claude Code faz o projeto inteiro: API, contratos, telas, testes, infraestrutura e documentação.

## O que saiu

- As regras do Codex: `AGENTS.md` da raiz e de `packages/`, e os trechos dele em `CLAUDE.md`, `apps/api`, `apps/web`, `README.md` e `ARCHITECTURE.md`.
- O executor `pnpm codex:task`, o scope guard (script, hook de pre-push e passo da CI) e as políticas `.ai/scope/`.
- Os prompts `.ai/prompts/codex/`.
- Os avisos "o Codex não deve editar" no topo dos arquivos do web. Os de segurança e integração viraram "arquivo sensível", que pede revisão.
- As variáveis `CODEX_*` do `.env.example`.

Tudo continua no histórico do Git: o último commit com esses arquivos é o `3707d002`.

## O que ficou

- **As regras técnicas do frontend**, que valem para quem escrever a tela. Foram para `apps/web/CLAUDE.md`.
- **`apps/web/AGENTS.md`**, só com o bloco que o próprio Next.js gera e recria no `next dev`.
- **A regra do layout raiz** (`await connection()`, ADR-0005), que o scope guard conferia. Agora é um teste (`src/lib/security/root-layout.test.ts`) e vale para qualquer branch.
- **O histórico:** tarefas concluídas, relatórios de entrega, pareceres, ADRs e notas de módulo continuam dizendo quem fez o quê. Trabalho futuro atribuído ao Codex nesses textos é do Claude Code.

## Consequências

- Não há mais espera por cota nem troca de arquivos entre agentes.
- **Perde-se a revisão cruzada:** antes, o Claude revisava a tela feita por outro agente. No lugar, o `CLAUDE.md` (seção 3) pede a releitura do diff inteiro antes de integrar, e os testes de componente, os E2E com axe e a CI continuam obrigatórios.
