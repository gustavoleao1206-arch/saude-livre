# T-0052 — Central de avisos (M14a e M14c)

## O que mudou

- Sino integrado ao shell pela fachada existente, sem modificá-la. Contagem `unseen`, selo até `9+`, nome acessível com o número real e região `aria-live="polite"`.
- Painel modal Radix com foco preso, fechamento por Escape/botão e devolução do foco ao sino. Exibe os oito primeiros avisos na ordem da API, marca os não vistos exibidos e atualiza a contagem somente após sucesso. Erros de leitura e marcação têm nova tentativa; falha de leitura remove a contagem.
- Leituras ao montar, abrir o painel, mudar o contexto da sessão/unidade e a cada cinco minutos. Nenhuma leitura é iniciada com a aba oculta; voltar à aba atualiza os dados. Respostas atrasadas de um contexto anterior são descartadas, e os timers/listeners são removidos ao desmontar.
- `/avisos`: lista completa, módulo, só não vistos, estados de carregamento/erro/vazio e acesso às rotinas para o Administrador. Módulo, gravidade textual, mensagem pronta, unidade e data em pt-BR em cada aviso. Estoque reutiliza `alertHref`; os demais destinos seguem o prompt.
- `/configuracoes/avisos`: seis rotinas do catálogo, switches, prazo apenas no lote (inteiro de 1 a 90), envio de todas as rotinas, feedback de gravação e aviso do alcance para toda a rede. Sem permissão de rede não consulta a configuração e informa que a tela é do Administrador da rede.
- As duas páginas novas usam `requireSession()` e `SessionSync`. Formulário com `method="post"`, conforme a verificação existente de segurança dos formulários.
- Auditoria traduz `items` com rotinas para rótulos legíveis, ligada/desligada e antecedência. Mantém o significado de `items` nos outros módulos.
- Cores semânticas existentes do design system; painel limitado à largura/altura da janela, conteúdo com quebra de texto e redução de movimento. Switch desligado tem borda contrastante e foco explícito.

## Os arquivos

Novos:

- `apps/web/src/features/notifications/feed.ts`
- `apps/web/src/features/notifications/items.tsx`
- `apps/web/src/features/notifications/bell.tsx`
- `apps/web/src/features/notifications/list.tsx`
- `apps/web/src/features/notifications/settings.tsx`
- `apps/web/src/app/(app)/avisos/page.tsx`
- `apps/web/src/app/(app)/configuracoes/avisos/page.tsx`
- `apps/web/tests/notifications/screens.test.tsx`
- `.ai/handoffs/T-0052-codex.md`

Integrações pontuais em arquivos existentes:

- `apps/web/src/components/shell/notifications.tsx`: substitui o placeholder por reexportação do novo sino.
- `apps/web/src/components/shell/app-shell.test.tsx`: mock local da fachada e atualização do teste do antigo placeholder.
- `apps/web/src/features/admin/audit-changes.ts`: tradução contextual das rotinas.

## Os comandos e resultados

- `pnpm --filter @sl/web lint`: aprovado, código 0.
- `pnpm --filter @sl/web typecheck`: aprovado, código 0; tipos de rotas gerados e TypeScript sem erros.
- `pnpm --filter @sl/web exec vitest run tests/notifications/screens.test.tsx`: **32/32 aprovados**. Contagem, limite visual, oito itens, marcação, falhas/repetição, foco e Escape, polling/visibilidade, descarte de resposta de outra unidade, links, filtros, seis rotinas, validação/limites, permissão de rede, falhas de configuração, auditoria e axe estrutural nos temas claro/escuro.
- `pnpm --filter @sl/web test`: resultado final **2.490 aprovados, 1 falhou, de 2.491**; 129 arquivos aprovados e 1 com falha. Única falha: `src/lib/security/session-gate.test.ts > rotas que exigem sessão > cobre todas as pastas do grupo (app)`. O catálogo protegido `SESSION_ROUTE_SEGMENTS` ainda não inclui `avisos`. Ver solicitação ao Claude abaixo. A primeira execução também apontou o método do formulário; corrigido e aprovado na segunda execução.
- `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`: aprovado, todos os arquivos conferidos formatados.
- `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`: **bloqueado pelo sandbox**, sem execução dos cenários. Next não conseguiu abrir `0.0.0.0:3200`: `listen EPERM: operation not permitted`.
- Verificação visual offline tentada com snapshots de DOM dos testes e CSS real compilado do Tailwind, para 375/768/1440 px nos dois temas: **bloqueada pelo sandbox** ao iniciar Chromium, `bootstrap_check_in ... Permission denied (1100)`, encerrado com `SIGTRAP`. Não houve aprovação visual, de geometria ou de axe com contraste no navegador. O axe em jsdom é estrutural, com `color-contrast` desativado; os testes existentes de contraste dos tokens passaram na suíte.
- `git diff --check`: aprovado.
- `node scripts/scope-guard.mjs --base HEAD`: aprovado, **12 arquivos dentro do escopo de T-0052**, incluindo arquivos novos e o relatório.
- Após o ajuste final de foco/borda dos switches, `pnpm --filter @sl/web exec vitest run tests/notifications/screens.test.tsx tests/contrast.test.ts`: **102/102 aprovados**, em dois arquivos.

## O que ficou de fora

- Alterações no catálogo de segurança, na fachada, na API, nos contratos e nas dependências: fora do escopo autorizado.
- E2E novos, atribuídos ao Claude. A execução da suíte existente e a inspeção visual real não puderam prosseguir no sandbox.
- Nenhum commit, push, alteração de branch ou acesso a serviços externos.

## Solicitações ao Claude

1. **Incluir `"avisos"` em `SESSION_ROUTE_SEGMENTS`, em `apps/web/src/lib/security/session-gate.ts`.** O arquivo é expressamente reservado ao Claude e proibido pela política de escopo. Essa atualização é necessária para aprovar o teste de cobertura das pastas protegidas e habilitar o redirecionamento antecipado do proxy sem cookie. A página criada já valida a sessão por `requireSession()`; não removi nem contornei a verificação que apontou a pendência.
2. Executar os E2E de integração e conferir ausência de rolagem horizontal e contraste no navegador em 375, 768 e 1440 px, claro/escuro, em ambiente que permita iniciar servidor e Chromium. Incluir troca de unidade com painel aberto, persistência de vistos e configuração entre usuários da rede.
