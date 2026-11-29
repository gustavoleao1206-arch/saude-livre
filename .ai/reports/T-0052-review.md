# T-0052 — Revisão do Claude (rodada 1, 29/11/2026)

**Parecer:** aprovada.

- **Escopo:** `scope-guard --files` com os 12 arquivos, todos no escopo.
  - Nos arquivos que já existiam, o mínimo: a barra de cima só passa a exportar o sino novo (`components/shell/notifications.tsx`), o teste do shell foi ajustado, e a auditoria ganhou os rótulos das rotinas.
  - O resto são arquivos novos: `features/notifications/**`, `/avisos`, `/configuracoes/avisos` e os testes.
- **Pedido do Codex atendido pelo Claude:** `/avisos` entrou em `SESSION_ROUTE_SEGMENTS` (`lib/security/session-gate.ts`).
- **Web:** lint, `typecheck`, `prettier --check` e testes verdes: 130 arquivos e 2.491 testes.
- **E2E com dados simulados** (build de produção, porta 3211):
  - 274 passaram e 2 instáveis passaram na segunda tentativa (axe e largura em pacotes e suprimentos, sob carga);
  - a API fictícia ganhou a central de avisos vazia, e o `design-system.spec` passou a usar o sino novo.
- **E2E de ponta a ponta** (`e2e/notifications-real.spec.ts`, projeto `fullstack-notifications`, no `sl_m10_test`, web 3193 e API 3393):
  - 12 de 12, contando o primeiro acesso do administrador;
  - cobre o sino com a contagem, o painel que marca os vistos, a lista e a rotina desligada (e religada);
  - em 4 telas, roda o axe e a conferência de rolagem horizontal, em 375, 768 e 1440 px e nos temas claro e escuro.
- **Segurança e LGPD:** as mensagens vêm prontas da API, sem pessoas. A leitura só acontece com a aba visível. A configuração só aparece para o Administrador; fora disso, a tela diz que é dele.
