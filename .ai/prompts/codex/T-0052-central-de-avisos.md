# T-0052 — Central de avisos: o sino, a lista e as rotinas (M14a e M14c)

## 0. Leitura obrigatória
- `AGENTS.md`, que prevalece sobre este prompt.
- `.ai/decisions/ADR-0025-central-de-avisos.md`.
- `.ai/architecture/M14-automacoes-ia.md`, seções 3.1, 3.3 e 8.1.
- A fachada `apps/web/src/features/notifications/data.ts`, que é do Claude: importe, não edite.
- `apps/web/node_modules/next/dist/docs/` antes de criar rotas (Next.js 16).

## 1. Identificação
Tarefa T-0052. Worktree `saude-livre-worktrees/codex-T-0052`, branch `feature/codex-T-0052-central-de-avisos`, a partir da `feature/claude-m10-m14-m15-analise`. Revisor: Claude.

## 2. Objetivo
Decisões do proprietário: a central de avisos fica só dentro do sistema (M14-4), e as rotinas prontas têm liga e desliga (M14-1). A API junta, na hora, os alertas que os módulos já calculam (estoque, financeiro, vendas e caixa) para quem lê, na unidade ativa.

## 3. Telas

**Arquivos novos, e o mínimo nos que já existem.** Outra tarefa (T-0051) mudou muitas páginas de `apps/web/src/app/(app)/**` numa branch que esta não tem, e as duas serão juntadas depois. Então:
- crie arquivos novos (componentes em `features/notifications/**`, as páginas novas e os testes);
- nos arquivos que já existem, como a barra de cima (`components/shell/**`) e `features/admin/audit-changes.ts`, mude só a linha ou o trecho necessário para encaixar o sino e os rótulos, sem reorganizar nem reformatar o resto.

- **Sino na barra de cima** (`components/shell/**`):
  - um botão "Avisos", com a contagem dos não vistos (`unseen`, até "9+");
  - o `aria-label` diz o número, por exemplo "Avisos: 3 não vistos";
  - lê `list()` ao montar, ao trocar de unidade e a cada 5 minutos com a aba visível (`document.visibilityState`);
  - nada de leitura em segundo plano com a aba escondida.
- **Painel do sino:**
  - os 8 primeiros avisos, não vistos primeiro (a API já ordena);
  - cada aviso mostra o módulo (`NOTIFICATION_SOURCE_LABELS`), a mensagem, a unidade, a data e um selo de gravidade com texto, nunca só cor;
  - o link do aviso, montado pela tela:
    - estoque: `alertHref` de `features/stock/overview.tsx` (importe);
    - financeiro: `/financeiro`;
    - vendas e caixa: `/vendas/caixa` para `cash_*`, `/vendas/aprovacoes` para `sale_request_pending`, `/vendas/${refId}` quando houver venda, e `/pacotes` para `package_*`;
  - abrir o painel marca como vistos os avisos mostrados (`markSeen`) e atualiza a contagem;
  - "Ver todos" abre `/avisos`.
- **`/avisos`:**
  - a lista completa da unidade ativa, com filtro por módulo e "só não vistos";
  - o estado vazio diz: "Nenhum aviso nesta unidade.";
  - a página segue o padrão das páginas protegidas (`requireSession()` e `SessionSync`).
- **`/configuracoes/avisos`, só com `admin.settings.manage`:**
  - as 6 rotinas de `NOTIFICATION_ROUTINE_CATALOG`, com o rótulo, o liga e desliga e, no "Lote perto do vencimento", o prazo em dias (de 1 a 90);
  - "Salvar" envia todas as rotinas (`updateSettings`);
  - explique que o aviso de uma rotina desligada some para toda a rede e que os avisos sem rotina aparecem sempre;
  - sem a permissão, a tela diz que é do Administrador da rede.
- **Auditoria:** em `features/admin/audit-changes.ts`, os rótulos de `notifications.settings_updated` (campo `items`).

## 4. Regras
- Nenhum dado de paciente: a mensagem já vem pronta da API.
- Falha da leitura: o sino mostra só o ícone, sem contagem, e o painel mostra o erro com "Tentar de novo".
- Acessibilidade WCAG 2.2 AA:
  - o painel abre e fecha pelo teclado, com o foco preso dentro e devolvido ao botão;
  - a contagem é anunciada com `aria-live="polite"`;
  - contraste ≥ 4,5:1.
- Sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro, em pt-BR.

## 5. Testes de componente
Troque a fachada no próprio arquivo: `vi.mock("@/features/notifications/data", …)`.

Cubra:
- a contagem e o `aria-label`;
- o painel marcando os vistos;
- os links por módulo;
- o filtro da lista;
- a configuração: o prazo só no lote, a validação de 1 a 90 e a tela sem permissão;
- a falha da leitura;
- o axe nas telas novas, nos temas claro e escuro.

Os E2E são do Claude.

## 6. Arquivos
- **Permitidos e proibidos:** `.ai/scope/T-0052.json`.
- Sem dependência nova e sem `git commit`.

## 7. Comandos
```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

## 8. Relatório (`.ai/handoffs/T-0052-codex.md`)
- O que mudou.
- Os arquivos.
- Os comandos, com a saída resumida.
- O que ficou de fora.
- "Solicitações ao Claude".
