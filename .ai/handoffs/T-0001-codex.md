# T-0001 — Design System base e App Shell

Responsável: Codex · Revisão: Claude Code · Data: 06/11/2026.
Branch: `feature/codex-T-0001-app-shell`. Alterações deixadas na worktree, sem commits.

## 1. Resumo do que foi entregue

- Tokens Tailwind v4: escalas 50–950 de navy, dourado, neutros e cores semânticas; pares de superfície/texto para claro e escuro; Inter mantida via `next/font`; cards de 10px e controles de 8px.
- Shell sobre o Sidebar shadcn/Radix: 264px expandido, 72px recolhido, cookie lido no servidor, drawer abaixo de 1024px, tooltips, navegação por permissões e itens “Em breve”.
- Seletor de cinco unidades em duas pessoas jurídicas fictícias, agrupadas por `legalEntityName`, com busca, troca de contexto e toast. `useSession().activeUnitId` acompanha a unidade selecionada.
- Palette Ctrl/⌘+K, ações rápidas, pacientes com CPF mascarado, notificações com leitura mock, temas claro/escuro/sistema, menu do usuário e placeholders de perfil/login.
- `/` redireciona para `/dashboard`; dashboard com quatro KPIs, dois gráficos Recharts, dados textuais alternativos, tabela interativa e alertas de estoque. Estados `loading`, `empty`, `error` por query apenas fora de produção.
- `/dev/design-system`: vitrine interativa dos primitivos e compostos, amostras dos dois temas e seletor global; bloqueada com `notFound()` em produção.
- Formulário demo com React Hook Form/Zod, CPF com dígitos verificadores e digitação protegida, telefone com máscara, data validada e responsável obrigatório abaixo de 18 anos. Envio apenas gera toast e limpa os campos.
- 72 testes Vitest aprovados. 27 cenários Playwright descobertos; execução de navegador bloqueada pelo sandbox antes do primeiro teste.

## 2. Arquivos criados/alterados — lista completa

- `.ai/handoffs/T-0001-codex.md` — criado.
- `apps/web/e2e/design-system.spec.ts` — criado.
- `apps/web/e2e/smoke.spec.ts` — alterado.
- `apps/web/src/app/(app)/agendamentos/novo/page.tsx` — criado.
- `apps/web/src/app/(app)/agendamentos/page.tsx` — criado.
- `apps/web/src/app/(app)/aplicacoes/page.tsx` — criado.
- `apps/web/src/app/(app)/configuracoes/page.tsx` — criado.
- `apps/web/src/app/(app)/dashboard/page.tsx` — criado.
- `apps/web/src/app/(app)/estoque/page.tsx` — criado.
- `apps/web/src/app/(app)/financeiro/page.tsx` — criado.
- `apps/web/src/app/(app)/layout.tsx` — criado.
- `apps/web/src/app/(app)/meu-perfil/page.tsx` — criado.
- `apps/web/src/app/(app)/pacientes/novo/page.tsx` — criado.
- `apps/web/src/app/(app)/pacientes/page.tsx` — criado.
- `apps/web/src/app/(app)/unidades/page.tsx` — criado.
- `apps/web/src/app/(app)/usuarios/page.tsx` — criado.
- `apps/web/src/app/(app)/vendas/nova/page.tsx` — criado.
- `apps/web/src/app/(app)/vendas/page.tsx` — criado.
- `apps/web/src/app/dev/design-system/page.tsx` — criado.
- `apps/web/src/app/globals.css` — alterado.
- `apps/web/src/app/layout.tsx` — alterado.
- `apps/web/src/app/login/page.tsx` — criado.
- `apps/web/src/app/not-found.tsx` — criado.
- `apps/web/src/app/page.tsx` — alterado.
- `apps/web/src/components/ds/chart-card.tsx` — criado.
- `apps/web/src/components/ds/data-table.test.tsx` — criado.
- `apps/web/src/components/ds/data-table.tsx` — criado.
- `apps/web/src/components/ds/empty-state.tsx` — criado.
- `apps/web/src/components/ds/error-state.tsx` — criado.
- `apps/web/src/components/ds/form-field.tsx` — criado.
- `apps/web/src/components/ds/kpi-card.tsx` — criado.
- `apps/web/src/components/ds/page-header.tsx` — criado.
- `apps/web/src/components/ds/pagination.tsx` — criado.
- `apps/web/src/components/ds/status-badge.test.tsx` — criado.
- `apps/web/src/components/ds/status-badge.tsx` — criado.
- `apps/web/src/components/shell/app-shell.test.tsx` — criado.
- `apps/web/src/components/shell/app-shell.tsx` — criado.
- `apps/web/src/components/shell/brand-logo.tsx` — criado.
- `apps/web/src/components/shell/global-search.tsx` — criado.
- `apps/web/src/components/shell/notifications.tsx` — criado.
- `apps/web/src/components/shell/providers.tsx` — criado.
- `apps/web/src/components/shell/theme-menu.tsx` — criado.
- `apps/web/src/components/shell/unit-selector.tsx` — criado.
- `apps/web/src/components/ui/breadcrumb.tsx` — alterado.
- `apps/web/src/components/ui/button.tsx` — alterado.
- `apps/web/src/components/ui/calendar.tsx` — alterado.
- `apps/web/src/components/ui/combobox.tsx` — criado.
- `apps/web/src/components/ui/command.tsx` — alterado.
- `apps/web/src/components/ui/date-picker.test.tsx` — criado.
- `apps/web/src/components/ui/date-picker.tsx` — criado.
- `apps/web/src/components/ui/dialog.tsx` — alterado.
- `apps/web/src/components/ui/input.tsx` — alterado.
- `apps/web/src/components/ui/pagination.tsx` — alterado.
- `apps/web/src/components/ui/select.tsx` — alterado.
- `apps/web/src/components/ui/sheet.tsx` — alterado.
- `apps/web/src/components/ui/sidebar.tsx` — alterado.
- `apps/web/src/components/ui/sonner.tsx` — alterado.
- `apps/web/src/components/ui/spinner.tsx` — alterado.
- `apps/web/src/components/ui/tabs.tsx` — alterado.
- `apps/web/src/components/ui/textarea.tsx` — alterado.
- `apps/web/src/config/navigation.ts` — criado.
- `apps/web/src/features/dashboard/dashboard.tsx` — criado.
- `apps/web/src/features/demo/design-system.tsx` — criado.
- `apps/web/src/features/demo/patient-form.test.tsx` — criado.
- `apps/web/src/features/demo/patient-form.tsx` — criado.
- `apps/web/src/features/demo/patient-schema.ts` — criado.
- `apps/web/src/hooks/use-mobile.ts` — alterado.
- `apps/web/src/lib/format.test.ts` — criado.
- `apps/web/src/lib/format.ts` — criado.
- `apps/web/src/lib/session/session-provider.tsx` — criado.
- `apps/web/src/mocks/dashboard.ts` — criado.
- `apps/web/src/mocks/mocks.test.ts` — criado.
- `apps/web/src/mocks/session.ts` — criado.
- `apps/web/tests/browser-mocks.ts` — criado.
- `apps/web/tests/contrast.test.ts` — criado.

## 3. Componentes

Caminhos abaixo são relativos a `apps/web/src/`. “E2E pendente” significa código de teste preparado, mas execução bloqueada pelo ambiente.

| Componente | Caminho | Variantes/recursos | Testes |
|---|---|---|---|
| Button | `components/ui/button.tsx` | primary/default, secondary, outline, ghost, destructive, link; sm/md/lg/icon; loading/disabled; tamanhos anteriores preservados | Interações do shell/formulário/tabela; vitrine E2E pendente |
| Input, Textarea, Select | `components/ui/{input,textarea,select}.tsx` | Padrão, erro, desabilitado; controles de 8px | Formulário e tabela; vitrine E2E pendente |
| Combobox | `components/ui/combobox.tsx` | Busca, seleção, vazio, disabled | Mesma composição Command/Popover do seletor de unidade; vitrine E2E pendente |
| DatePicker, Calendar | `components/ui/{date-picker,calendar}.tsx` | Calendário e rótulos acessíveis pt-BR, seleção única | `components/ui/date-picker.test.tsx` |
| Checkbox, RadioGroup, Switch | `components/ui/{checkbox,radio-group,switch}.tsx` | Selecionado/não selecionado, parcial, disabled, switch pequeno | Seleção da tabela; vitrine E2E pendente |
| Label, Field | `components/ui/{label,field}.tsx` | Rótulo, ajuda, erro e agrupamento | Testes de FormField/formulário |
| Card, Badge, Avatar | `components/ui/{card,badge,avatar}.tsx` | Cards padrão/compacto; seis variantes de badge; três tamanhos de avatar | StatusBadge e shell; vitrine E2E pendente |
| Tooltip, Dialog, Sheet, Popover, DropdownMenu, Tabs | `components/ui/` | Tooltips, diálogo, quatro lados de Sheet, popover, menu, abas padrão/linha | Shell e tabela; foco do drawer E2E pendente |
| Toast, Alert, Skeleton, Spinner, Kbd, Empty | `components/ui/{sonner,alert,skeleton,spinner,kbd,empty}.tsx` | Sucesso/erro/atenção/informação/carregamento, alertas padrão/destrutivo, estados de espera/vazio | Estados da tabela e notificações; vitrine E2E pendente |
| FormField | `components/ds/form-field.tsx` | Genérico RHF; label, ajuda, erro e associações aria | `features/demo/patient-form.test.tsx` |
| StatusBadge | `components/ds/status-badge.tsx` | success/warning/danger/info/neutral; oito rótulos de domínio | `components/ds/status-badge.test.tsx`: 8 casos |
| EmptyState, ErrorState | `components/ds/{empty-state,error-state}.tsx` | Texto configurável, ação, tentar novamente | Tabela, notificações; estados do dashboard E2E pendente |
| KpiCard, ChartCard | `components/ds/{kpi-card,chart-card}.tsx` | Variação positiva/negativa e inversa; título/descrição/ação/conteúdo | Contrastes de tokens; dashboard E2E pendente |
| PageHeader, Breadcrumbs | `components/ds/page-header.tsx` | Título, descrição, ações e caminho navegável | Smoke/vitrine E2E pendente |
| Pagination | `components/ds/pagination.tsx` | Limites anterior/próxima e anúncio de página | `components/ds/data-table.test.tsx` |
| DataTable | `components/ds/data-table.tsx` | Ordenação, busca, filtro por coluna, paginação, seleção, colunas, densidade, ações, loading/vazio | `components/ds/data-table.test.tsx`: 3 testes de comportamento |
| BrandLogo | `components/shell/brand-logo.tsx` | Completo/compacto, monograma SL | Shell; visual E2E pendente |
| AppShell, UnitSelector, GlobalSearch, Notifications, ThemeMenu | `components/shell/` | Sidebar/drawer, permissões, busca de unidade, atalhos, notificações, três temas, menu do usuário | `components/shell/app-shell.test.tsx`: 9 testes |
| SessionProvider, ActiveUnitProvider | `lib/session/session-provider.tsx` | Fonte mock isolada; três perfis; troca de unidade | Shell + validação dos mocks |
| Dashboard | `features/dashboard/dashboard.tsx` | Normal/loading/empty/error; KPIs, gráficos, tabela e estoque | Mocks; 10 cenários visuais E2E pendentes |
| DesignSystem, PatientForm | `features/demo/` | Vitrine nos temas claro/escuro; validação local e responsável condicional | 4 testes do formulário; 10 cenários visuais E2E pendentes |

## 4. Decisões de design e justificativas

- Navegação navy com indicador dourado e superfícies claras de baixa saturação para separar navegação e operação. No escuro, superfícies derivam do navy; botões primários mantêm fundo navy/texto branco e borda visível.
- Dourado aparece como acento ou fundo com texto navy. Os pares centrais de texto/superfície e as bordas/foco de controles têm testes numéricos de contraste (33 casos); isso não substitui a auditoria do DOM renderizado.
- Gráficos sem animação e com tabelas expansíveis para consulta sem depender de cor, hover ou SVG. `prefers-reduced-motion` também desativa transições/animações dos controles.
- Layout fluido, grids que se empilham e overflow horizontal limitado à região rotulada da tabela. Testes visuais previstos em 360, 375, 768, 1024 e 1440px, claro/escuro.
- Cookie `sidebar_state` lido com `await cookies()` e atualizado pelo primitivo, evitando restaurar a largura só após a hidratação. Preferência de sete dias, `SameSite=Lax`.
- `await connection()` preservado. `getCspNonce()` é importado sem alterar segurança, e o nonce chega ao `ThemeProvider`. Não foram adicionadas dependências nem recursos remotos.
- `CommandDialog` recebeu título/descrição dentro do conteúdo do diálogo; o `Command` usa rótulo próprio para evitar que o `aria-labelledby` gerado pelo cmdk anule o nome acessível do campo.
- Calendar usa o locale estendido do `react-day-picker/locale`, incluindo rótulos de navegação e seleção em português, além das datas.
- CPF: campo de senha com máscara de pontuação durante a digitação e prévia parcial `***.456.789-**`. Não há botão para revelar o número, persistência, logs ou envio. Os resultados da palette e a tabela contêm apenas CPF já mascarado.
- Os contratos disponibilizados não contêm esquemas de dashboard; foram criados esquemas Zod locais para seus mocks, sem modificar `packages`. Sessões e notificações usam os esquemas oficiais de `@sl/contracts` nos testes.
- Não foi criado QueryClientProvider porque não há consultas remotas nesta tarefa.

## 5. Resultados dos comandos obrigatórios

Executados a partir da raiz da worktree em 06/11/2026.

| Comando | Resultado | Nº de testes |
|---|---|---|
| `pnpm --filter @sl/web lint` | APROVADO, exit 0, sem erros ou avisos do ESLint | — |
| `pnpm --filter @sl/web typecheck` | APROVADO, exit 0; `next typegen` e `tsc --noEmit` | — |
| `pnpm --filter @sl/web test` | APROVADO, exit 0; 9 arquivos aprovados | 72 aprovados |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | BLOQUEADO ao iniciar servidor, exit 1 | 0 executados; 27 descobertos separadamente |

Resumo da saída final:

```text
$ eslint .
(exit 0)

$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
(exit 0)

$ vitest run
Test Files  9 passed (9)
     Tests  72 passed (72)
  Duration  1.92s
(exit 0)
```

Vitest emitiu um aviso informativo preexistente sobre `vite-tsconfig-paths` ter alternativa nativa no Vite. A configuração proibida não foi alterada.

Erro exato do E2E:

```text
$ playwright test
[WebServer] ⨯ Failed to start server
[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
[WebServer]     at new Promise (<anonymous>) {
[WebServer]   code: 'EPERM',
[WebServer]   errno: -1,
[WebServer]   syscall: 'listen',
[WebServer]   address: '0.0.0.0',
[WebServer]   port: 3200
[WebServer] }
Error: Process from config.webServer was not able to start. Exit code: 1
```

Verificação complementar executada: `pnpm --filter @sl/web exec playwright test --list` → exit 0, 27 testes em 2 arquivos. Isso comprova a descoberta, não a aprovação dos testes.

`node scripts/scope-guard.mjs` → exit 0: **75 arquivos verificados, todos no escopo de T-0001**. `git diff --check` → exit 0, sem problemas de whitespace.

As asserções existentes de CSP, cabeçalhos, console, 404, acessibilidade e roteamento de API permanecem intactas em `e2e/smoke.spec.ts`; somente o título esperado da página inicial passou a ser “Dashboard”.

## 6. Capturas de tela

Nenhuma captura foi gerada: o servidor foi bloqueado antes de iniciar o navegador. A inspeção visual em navegador e a auditoria axe NÃO estão aprovadas.

Os testes estão preparados para gravar 20 arquivos nestes padrões:

- `apps/web/e2e/__screenshots__/T-0001/dashboard-{360,375,768,1024,1440}-{light,dark}.png`
- `apps/web/e2e/__screenshots__/T-0001/design-system-{360,375,768,1024,1440}-{light,dark}.png`

Em CI de produção, a vitrine deve responder 404. Para as capturas/axe da vitrine, usar execução de desenvolvimento, sem `CI` habilitado, conforme a configuração existente.

## 7. Desvios do escopo

Nenhum arquivo fora da lista permitida foi alterado. Nenhuma dependência foi adicionada, removida ou atualizada. Não houve commit, push, troca de branch, edição de contratos/backend/configurações ou acesso intencional à rede.

A única entrega de verificação pendente é E2E/capturas/axe, devido ao `EPERM` do sandbox, situação explicitamente prevista pela tarefa.

## 8. Limitações e pendências conhecidas

- Validar visualmente o layout real nos cinco viewports, ambos os temas, drawer/foco e overlays. Os testes de componentes e de contraste não comprovam ausência de overflow nem zero violações axe no navegador.
- Os perfis e estados demonstrativos por query são desativados em produção. A vitrine retorna 404 em produção.
- Não há autenticação, persistência de pacientes, API, autorização de backend ou mutações remotas. “Sair” apenas navega para o placeholder `/login`.
- Unidades, notificações e formulário têm estado apenas em memória; a sidebar usa cookie e o tema usa a persistência do next-themes. A troca de unidade ajusta sinteticamente KPIs/gráficos; a agenda e os alertas usam fixtures demonstrativas compartilhadas.
- A data de referência dos dados é fixa em 06/11/2026. Os números não representam clínicas reais.
- O logotipo é provisório. A fonte Inter permanece configurada como antes; não houve build de produção nem validação de download de fonte nesta execução.

## 9. Solicitações ao Claude

1. Executar `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` em ambiente que permita abrir a porta e iniciar Chromium; revisar as capturas e resultados de axe antes do aceite visual.
2. Executar também a revisão de CSP em produção, preservando a exigência de nonce e o 404 da vitrine.
3. Nenhuma dependência, contrato, endpoint ou ajuste de configuração é solicitado para esta tarefa. Na futura integração, substituir a fonte mock de sessão e fornecer os dados reais pela camada de API já existente.

## 10. Riscos percebidos

- **Segurança:** permissões do cliente apenas controlam UX. A sessão admin mock padrão não serve como mecanismo de acesso real; sua substituição pela sessão autorizada do backend é requisito da integração futura.
- **LGPD:** somente fixtures fictícias; CPF mascarado nas listagens e protegido no formulário. O formulário mantém o valor digitado em memória para validação, sem salvar/transmitir ou registrar no console.
- **Acessibilidade:** testes de teclado/componentes e pares de tokens passaram. Auditoria axe, contraste de todas as combinações renderizadas e foco em navegador real aguardam a execução E2E.
- **Desempenho:** gráficos e TanStack Table são client-side; dados pequenos e animações de gráficos desativadas. Paginação e filtros locais são apropriados para o mock; volumes reais precisarão de consultas/paginação no backend.

## Rodada 2

Correções de revisão executadas em 06/11/2026, na mesma worktree e branch, sobre o checkpoint. Esta seção atualiza os resultados e decisões anteriores, especialmente a descrição do campo CPF. Nenhum commit, dependência ou acesso à rede foi realizado.

### 1. Contraste no tema escuro

- `apps/web/src/app/globals.css`: novo token `--link` exposto como `--color-link` no Tailwind. Claro: `#1e2d5a`; escuro: navy 300 `#a5bce0`. A cor primária dos botões permanece independente da cor de ações textuais. Removida a regra de camada que tentava sobrescrever a cor da variante link e perdia para a classe utilitária.
- `apps/web/src/components/ui/button.tsx` e `badge.tsx`: variantes `link` usam `text-link`, cobrindo também os links renderizados com essas variantes dentro dos cards.
- `apps/web/src/components/ui/empty.tsx` e `field.tsx`: links no hover também usam `text-link`. Não restam usos de `text-primary` como cor textual isolada em `src`; `text-primary-foreground` continua nos fundos primários.
- `apps/web/tests/contrast.test.ts`: adicionados oito pares (link sobre background, card, popover e muted, nos dois temas). O leitor de tokens agora tolera a quebra de linha do seletor `:root, .light` produzida pelo Prettier.
- Contrastes calculados no escuro: background **9,15:1**, card **8,10:1**, popover **7,31:1**, muted **6,72:1**. Todos superam a meta de 4,5:1. Isso não substitui a auditoria axe em navegador.

### 2. Drawer móvel e Escape

- `apps/web/src/components/ui/sidebar.tsx`: `SidebarMenuButton` retorna o botão sem montar Tooltip quando `isMobile || state !== "collapsed"`. O Tooltip permanece apenas no desktop recolhido.
- O `onOpenAutoFocus` do drawer foca o primeiro item disponível, excluindo itens `aria-disabled` e `disabled`, com fallback para Fechar. Mantido o retorno do foco ao gatilho no fechamento.
- `apps/web/src/components/shell/sidebar.test.tsx` (novo): reproduz menu com item indisponível antes do disponível e estado desktop recolhido. Verifica foco inicial em Dashboard, fechamento com um único Escape e retorno ao gatilho. Aprovado.
- `apps/web/e2e/design-system.spec.ts`: cenário existente mantém as 24 navegações com Tab dentro do drawer, um único Escape e a asserção de foco no gatilho. Acrescentada a asserção do foco inicial em Dashboard; cenário parametrizado para **375×812 e 768×1024**. Nenhuma asserção foi removida ou afrouxada.

### 3. CPF no formulário demo

- `apps/web/src/features/demo/patient-form.tsx`: campo agora usa `type="text"`, `inputMode="numeric"`, `autoComplete="off"`, `spellCheck={false}` e máscara de digitação `000.000.000-00`. Removida a descrição de “digitação protegida” e a prévia parcial do próprio campo. Ajuda orienta a usar CPF fictício.
- Validação dos dígitos verificadores mantida. Listagens e pesquisa continuam com CPF parcialmente mascarado; o valor completo fica no campo de edição do formulário demonstrativo.
- `apps/web/src/features/demo/patient-form.test.tsx`: verifica atributos do campo, máscara ao digitar e colar, erro de dígitos verificadores, correção por teclado, remoção do erro e limpeza do campo. Mantidas as verificações de responsável legal e datas.

### 4. Formatação

Executado o comando solicitado:

```bash
pnpm exec prettier --write "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"
```

Os arquivos da entrega inicial em `src/app`, `src/components/ds`, `src/components/shell`, `src/config/navigation.ts`, `src/features`, `src/lib/format*`, `src/lib/session`, `src/mocks`, `tests` e `e2e/design-system.spec.ts` foram formatados. Fora das correções funcionais descritas acima e do novo teste, as mudanças são de formatação. Os primitivos em `src/components/ui` mantêm o estilo existente, conforme `.prettierignore`.

O primeiro `--check` identificou `tests/browser-mocks.ts` ainda fora do padrão após a primeira passagem. Uma segunda execução do Prettier nesse arquivo resolveu o problema; o `--check` final passou. O novo teste do drawer também foi formatado. Os arquivos proibidos abrangidos pelo glob permaneceram sem diff, assim como `e2e/smoke.spec.ts`.

### Resultados dos comandos

| Comando | Resultado final | Resumo |
|---|---|---|
| `pnpm --filter @sl/web lint` | APROVADO — exit 0 | ESLint sem erros ou avisos |
| `pnpm --filter @sl/web typecheck` | APROVADO — exit 0 | `next typegen` e `tsc --noEmit` |
| `pnpm --filter @sl/web test` | APROVADO — exit 0 | **82 testes em 10 arquivos** |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"` | APROVADO — exit 0 | `All matched files use Prettier code style!` |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | BLOQUEADO — exit 1 | Servidor impedido pelo sandbox; nenhum teste de navegador executado |

Resumo das saídas finais:

```text
$ eslint .
(exit 0)

$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
(exit 0)

$ vitest run
Test Files  10 passed (10)
     Tests  82 passed (82)
  Duration  1.87s
(exit 0)

$ prettier --check ...
Checking formatting...
All matched files use Prettier code style!
(exit 0)
```

O Vitest mantém o aviso informativo preexistente de `vite-tsconfig-paths`, sem falha de testes. Não foi alterada sua configuração.

Erro do E2E:

```text
$ playwright test
[WebServer] ⨯ Failed to start server
[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
[WebServer]     at new Promise (<anonymous>) {
[WebServer]   code: 'EPERM',
[WebServer]   errno: -1,
[WebServer]   syscall: 'listen',
[WebServer]   address: '0.0.0.0',
[WebServer]   port: 3200
[WebServer] }
Error: Process from config.webServer was not able to start. Exit code: 1
```

Verificação complementar: `pnpm --filter @sl/web exec playwright test --list` → exit 0, **28 testes em 2 arquivos**. Descoberta não significa execução nem aprovação.

### Pendências / solicitações ao Claude

- Executar `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` fora do sandbox, confirmando axe nos cinco viewports/ambos os temas e fechamento/foco do drawer em 375px e 768px. Nenhuma nova captura foi produzida nesta rodada.
- Nenhuma dependência, mudança de contrato ou configuração é necessária. Alterações deixadas na worktree para revisão, sem commits.

Verificações finais de escopo: `node scripts/scope-guard.mjs` → exit 0, **79 arquivos verificados, todos no escopo de T-0001**; `git diff --check` → exit 0, sem problemas de whitespace. O layout raiz mantém `await connection()` e o nonce do `ThemeProvider`.
