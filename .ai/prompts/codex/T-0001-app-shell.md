# T-0001 — Design System base e App Shell do SAÚDE LIVRE CRM

## 0. Leitura obrigatória antes de começar

1. `AGENTS.md` (raiz) e `apps/web/AGENTS.md` — regras e limites do seu escopo. Em caso de conflito, o AGENTS.md prevalece sobre este prompt.
2. `.ai/scope/codex.json` — caminhos que você pode alterar (o Claude verifica automaticamente).
3. `packages/contracts/src/session.ts` e `packages/contracts/src/permissions.ts` — tipos e esquemas (SOMENTE LEITURA).
4. Documentação do Next.js 16 em `apps/web/node_modules/next/dist/docs/` — leia o que for usar (layouts, route groups, `connection`, `redirect`, `notFound`, fontes). As APIs mudaram em relação ao seu treinamento.
5. Os componentes já gerados em `apps/web/src/components/ui/` (shadcn/ui, base Radix, preset Nova) — inclusive `sidebar.tsx`.

## 1. Identificação

- Tarefa: **T-0001**
- Worktree: `../saude-livre-worktrees/codex-T-0001` (já criada; dependências instaladas)
- Branch: `feature/codex-T-0001-app-shell` (base: `develop`)
- Responsável: Codex (frontend) · Revisor: Claude Code
- **Não faça commits.** Deixe as alterações na worktree; o Claude revisa e commita.

## 2. Objetivo

Construir o **Design System base** (tokens claro/escuro + componentes reutilizáveis) e o **layout administrativo (App Shell)** do SAÚDE LIVRE CRM, com:

- (a) um **Dashboard de demonstração** em `/dashboard`;
- (b) uma **vitrine de componentes** em `/dev/design-system`;

usando **exclusivamente dados mockados e tipados**. Não há backend nesta tarefa.

## 3. Contexto do produto

Sistema de gestão para uma rede de **clínicas de vacinação** com várias unidades (filiais) e mais de uma pessoa jurídica (CNPJ). Perfis: recepção, caixa, aplicador (enfermagem), gerente de unidade, financeiro e administrador. Uso: desktop na recepção/caixa, tablet na sala de aplicação, celular para gestores. Interface **100% em pt-BR**, moeda BRL, datas `dd/mm/aaaa`.

Referências de **experiência** (não de visual): ERPs modernos, dashboards SaaS profissionais, sistemas de gestão clínica. Não copie interfaces protegidas.

## 4. Telas e componentes

### 4.1 Estrutura de rotas

- `src/app/page.tsx` → redireciona para `/dashboard` (substitui a página provisória da Fase 0).
- `src/app/(app)/layout.tsx` → App Shell (sidebar + topbar + área de conteúdo).
- `src/app/(app)/dashboard/page.tsx` → Dashboard demo.
- Rotas placeholder para os itens de menu "disponíveis" que ainda não existem (ex.: `/pacientes`) → página com `EmptyState` "Módulo em construção".
- `src/app/dev/design-system/page.tsx` → vitrine; chame `notFound()` quando `process.env.NODE_ENV === "production"`.
- `src/app/layout.tsx` (raiz): pode receber os providers (`ThemeProvider` do next-themes com `nonce={await getCspNonce()}`, `TooltipProvider`, `Toaster` do sonner, `QueryClientProvider` se usar). **Mantenha `await connection()`** — é exigência de segurança (CSP com nonce).

### 4.2 App Shell — `src/components/shell/`

**Sidebar recolhível** (construa sobre `src/components/ui/sidebar.tsx`):
- Expandida 264px, recolhida 72px (somente ícones + tooltip); estado persistido em cookie.
- Navegação definida em `src/config/navigation.ts`, com estes grupos:
  - Visão geral: Dashboard.
  - Atendimento: Pacientes, Agendamentos, Aplicações.
  - Comercial: Vendas e caixa, Pacotes, CRM.
  - Suprimentos: Estoque de vacinas, Compras, Fornecedores.
  - Gestão: Financeiro, Relatórios, Fiscal.
  - Administração: Unidades, Usuários e permissões, Configurações.
- Tipo do item: `{ id, label, href, icon, permission?: PermissionCode, status: "available" | "soon", badge?: number }`.
- Itens `"soon"` aparecem desabilitados, com o selo "Em breve".
- Itens cuja `permission` não está em `session.permissions` **não são renderizados**.
- Abaixo de 1024px, a sidebar vira drawer (Sheet), com foco preso e devolvido ao gatilho ao fechar.

**Topbar:**
- **Seletor de unidade**: combobox com busca. As unidades aparecem agrupadas por `legalEntityName`, com nome e cidade/UF. A troca passa por um `ActiveUnitProvider`; nesta tarefa, ela atualiza o estado do mock e mostra o toast "Unidade alterada para {nome}".
- **Pesquisa global**: campo que abre uma Command Palette (`src/components/ui/command.tsx`) com Ctrl/⌘+K. Grupos:
  - Navegação: os itens do menu.
  - Ações rápidas: Nova venda, Novo agendamento e Novo paciente, levando a rotas placeholder.
  - Pacientes: resultados do mock com nome e CPF **mascarado** (`***.456.789-**`). Nunca exiba o CPF completo.
- **Notificações**: sino com contador e popover com `NotificationItem[]`. Inclui a ação "Marcar todas como lidas" (mock) e o estado vazio. Use `href` só como rota interna.
- **Tema**: claro / escuro / sistema (next-themes), sem flash na carga.
- **Menu do usuário**: nome, e-mail, papel na unidade ativa, "Meu perfil" e "Sair". "Sair" apenas navega para `/login` (placeholder simples). **Não implemente autenticação.**
- `PageHeader` (título, descrição, ações) e `Breadcrumbs`.

### 4.3 Dashboard demo — `src/app/(app)/dashboard`

- 4 `KpiCard`: Vendas do dia (BRL), Aplicações do dia, Agendamentos de hoje e Lotes vencendo em 30 dias. Cada um com variação % e sparkline opcional.
- Gráfico de área com as vendas dos últimos 30 dias (`src/components/ui/chart.tsx`, Recharts).
- Gráfico de barras com as aplicações por vacina (top 8).
- `DataTable` "Próximos agendamentos".
- Card "Alertas de estoque" (vacina, lote, validade, disponível), com `StatusBadge`.
- Dados em `src/mocks/dashboard.ts`, tipados e fictícios.
- Estados, controlados por query string **apenas fora de produção**:
  - `?state=loading` → skeletons;
  - `?state=empty` → `EmptyState`;
  - `?state=error` → `ErrorState` com "Tentar novamente".

### 4.4 Vitrine — `src/app/dev/design-system`

Exiba todos os componentes abaixo, em todas as variantes e nos dois temas.

**Primitivos** (`src/components/ui`, já gerados — personalize-os conforme a identidade):
- Button: variantes primary, secondary, outline, ghost, destructive e link; tamanhos sm, md, lg e icon; estado loading.
- Campos: Input, Textarea, Select, Combobox (Popover + Command), Checkbox, RadioGroup, Switch, DatePicker pt-BR (Calendar + Popover), Label e Field.
- Conteúdo e sobreposições: Card, Badge, Avatar, Tooltip, Dialog, Sheet, Popover, DropdownMenu e Tabs.
- Feedback: Toast (sonner), Alert, Skeleton, Spinner, Kbd e Empty.

**Compostos** (`src/components/ds`):
- `FormField`: label, ajuda e erro, integrado ao React Hook Form.
- `StatusBadge`: tons success, warning, danger, info e neutral, com os rótulos de domínio Disponível, Reservado, Bloqueado, Vencido, Agendado, Aplicado, Cancelado e Pendente.
- `EmptyState`, `ErrorState`, `KpiCard`, `ChartCard`, `PageHeader` e `Pagination`.
- `DataTable` (TanStack Table v8), com:
  - ordenação, busca e filtro por coluna;
  - paginação, seleção de linhas e visibilidade de colunas;
  - densidade confortável ou compacta;
  - toolbar de ações;
  - estados de carregamento e vazio.

**Formulário demonstrativo** "Cadastro de paciente (demo)", em `src/features/demo`:
- Campos: nome, data de nascimento, CPF (máscara + dígitos verificadores), telefone (máscara), e-mail e responsável legal (exibido se a pessoa tiver menos de 18 anos).
- Validação Zod local, apenas demonstrativa.
- O envio só exibe um toast.

## 5. Identidade visual

Tokens no Tailwind v4 (`@theme`) em `src/app/globals.css`, substituindo a paleta neutra do preset:

- Primária navy `#1E2D5A` · acento dourado `#C4962A` · branco `#FFFFFF` · fundo claro `#F5F7FA`.
- Gere escalas 50–950 de navy e dourado, os neutros e os tons semânticos (success, warning, danger, info) para os dois temas. Mantenha as variáveis que os componentes shadcn esperam (`--primary`, `--sidebar-*`, `--chart-1..5` etc.).

**Contraste (obrigatório):**
- navy sobre branco ≈ 13:1 (ok);
- navy sobre dourado ≈ 4,9:1 (ok);
- dourado sobre branco ≈ 2,7:1 → **proibido para texto**. O dourado é acento: indicadores, bordas, ícones e destaques com texto navy.
- Botão primário: fundo navy, texto branco.

**Tema escuro:** superfícies derivadas do navy e acento dourado preservado. Todos os pares devem ficar ≥ 4,5:1 para texto e ≥ 3:1 para componentes de UI.

**Demais tokens:**
- Tipografia: Inter (já configurada em `layout.tsx` via `next/font`), com `tabular-nums` em valores numéricos.
- Raio de 10px em cards e 8px em controles; grade de 4px; sombras sutis.
- Ícones lucide-react, com traço 1.75.
- Logo: componente `<BrandLogo>` com o monograma "SL" + "SAÚDE LIVRE CRM", em `src/components/shell/brand-logo.tsx`. É um placeholder; o logo oficial virá depois.

## 6. Contratos e tipos (fornecidos — NÃO editar)

`@sl/contracts` exporta, entre outros:

- `PermissionCode`: enum com 16 códigos (`dashboard.view`, `patients.read`, `appointments.read`, `applications.read`, `sales.read`, `packages.read`, `crm.read`, `stock.read`, `purchases.read`, `suppliers.read`, `finance.read`, `reports.read`, `fiscal.read`, `admin.units.manage`, `admin.users.manage`, `admin.settings.manage`).
- `SessionUnit`: `{ id, name, city, uf, legalEntityId, legalEntityName }`.
- `SessionContext`: `{ user: { id, name, email, avatarUrl, roleLabel }, tenant: { id, name }, units, activeUnitId, permissions }`. A `activeUnitId` deve pertencer a `units`.
- `NotificationKind`: `"stock_low" | "lot_expiring" | "appointment" | "finance" | "system"`.
- `NotificationItem`: `{ id, kind, title, description, createdAt, readAt, href }`. `href` é uma rota interna relativa ou `null`.
- Esquemas Zod correspondentes: `SessionContextSchema`, `NotificationItemSchema` etc.

**Fonte de dados:**
- Crie `SessionProvider`/`useSession()` e `ActiveUnitProvider` em `src/lib/session/`, consumindo `getMockSession()` de `src/mocks/session.ts`.
- Isole a fonte de dados atrás dessa interface: o Claude vai trocá-la pela API depois.
- Os mocks usam UUIDs válidos, nomes fictícios e pelo menos 2 CNPJs com 2 a 3 unidades cada (cidades do Nordeste).
- Os mocks **devem ser validados pelos esquemas** (`SessionContextSchema.parse`, `NotificationItemSchema.array().parse`) em um teste.

## 7. Permissões

Perfis de mock selecionáveis por `?profile=`, **somente fora de produção**:

| Perfil | Permissões |
|---|---|
| `admin` | todos os códigos |
| `recepcao` | `dashboard.view`, `patients.read`, `appointments.read`, `sales.read` |
| `aplicador` | `dashboard.view`, `appointments.read`, `applications.read`, `stock.read` |

Ocultar no frontend é apenas UX. Não crie lógica de "segurança" no cliente.

## 8. Regras de UX, validação e acessibilidade

- Formatação com `Intl` pt-BR (BRL, datas, números) em `src/lib/format.ts`, com testes em `src/lib/format.test.ts`.
- **WCAG 2.2 AA:**
  - teclado completo e foco visível;
  - roles e atributos aria corretos;
  - alvos de toque ≥ 24px (ideal 44px em toque);
  - respeito a `prefers-reduced-motion`.
- Microinterações de 150 a 200ms, sem bloquear a interação.
- Responsivo a partir de 360px de largura, sem rolagem horizontal da página.
- Nenhum texto em inglês na interface. Nenhum dado real.
- Nada de recursos externos: CDNs, fontes ou imagens remotas. A CSP bloqueia.

## 9. Dependências

Já instaladas em `apps/web`:

| Uso | Pacotes |
|---|---|
| Base | next 16.4, react 19.3, tailwindcss 4.3, tw-animate-css |
| Primitivos | shadcn/ui (primitivos gerados), radix-ui, class-variance-authority, cn |
| Ícones e gráficos | lucide-react, recharts 3.10 |
| Datas | react-day-picker 10, date-fns 4 |
| Comandos, tema e toasts | cmdk, next-themes, sonner |
| Dados e formulários | @tanstack/react-table 8, @tanstack/react-query 5, react-hook-form 7, @hookform/resolvers 5, zod 4 |
| Testes | vitest, @testing-library/react, @testing-library/user-event, @testing-library/jest-dom, @playwright/test, @axe-core/playwright |

**Não** adicione, remova nem atualize dependências, e **não** edite `package.json` nem o lockfile. O sandbox também não tem rede. Se precisar de algo, registre em "Solicitações ao Claude" no relatório.

## 10. Arquivos PERMITIDOS

- `apps/web/src/app/**` (exceto `apps/web/src/app/api/**`)
- `apps/web/src/components/**`
- `apps/web/src/features/**`
- `apps/web/src/config/navigation.ts`
- `apps/web/src/hooks/**`
- `apps/web/src/lib/format.ts`, `apps/web/src/lib/format.test.ts`, `apps/web/src/lib/utils.ts`, `apps/web/src/lib/session/**`
- `apps/web/src/mocks/**`
- `apps/web/public/brand/**`
- `apps/web/tests/**`, `apps/web/e2e/**`
- `.ai/handoffs/T-0001-codex.md` (seu relatório)

## 11. Arquivos e ações PROIBIDOS

**Arquivos:**
- `apps/api/**`, `packages/**`, `infra/**`, `scripts/**`, `.github/**`
- Qualquer `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig*.json`, `eslint.config.*`, `next.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `components.json`, `.env*`
- `apps/web/src/proxy.ts`, `apps/web/src/lib/security/**`, `apps/web/src/lib/api/**`, `apps/web/src/app/api/**`
- `AGENTS.md`, `CLAUDE.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `DEVELOPMENT_STATUS.md` e `.ai/**` (exceto o seu relatório)

**Ações:**
- `git commit`, `push`, `merge`, `rebase`, `reset`, `checkout`/`switch` de branch, `stash`.
- Instalar pacotes, acessar a rede, usar dados reais ou colocar segredos no código.
- Em `e2e/smoke.spec.ts`, você pode adaptar o teste da página inicial (`/` agora redireciona para `/dashboard`). **Não remova nem afrouxe** as verificações de CSP, de cabeçalhos, da página 404, de erros de console e de acessibilidade.

## 12. Ambiente

- Rode os comandos a partir da raiz da worktree.
- O servidor de testes E2E usa a porta do `WEB_PORT` (3200); o Playwright o sobe sozinho.
- Se o sandbox impedir o E2E (Chromium ou porta), registre o erro exato no relatório. O Claude vai executá-lo na revisão.
- Se o download da fonte Inter falhar por falta de rede no `next dev`, ignore: o fallback local é aceitável nesta tarefa.

## 13. Critérios de aceite

1. O shell funciona em 375, 768, 1024 e 1440px, nos temas claro e escuro, sem rolagem horizontal.
2. A sidebar recolhe e expande, persiste o estado e vira drawer abaixo de 1024px.
3. O seletor de unidade lista as unidades agrupadas por CNPJ e troca a unidade ativa, com toast.
4. Ctrl/⌘+K abre a palette. A navegação por teclado funciona e o CPF aparece sempre mascarado.
5. As notificações exibem o contador, a lista, "Marcar todas como lidas" e o estado vazio.
6. O menu respeita os perfis `admin`, `recepcao` e `aplicador`.
7. O dashboard exibe os KPIs, os 2 gráficos, a tabela, os alertas e os estados loading/empty/error.
8. A vitrine exibe todos os componentes da seção 4.4 nos dois temas.
9. Nenhum par texto/fundo fica abaixo de 4,5:1, e não há texto dourado sobre branco.
10. Zero erros de lint e de tipos; testes verdes; zero violações axe "serious" ou "critical" em `/dashboard` e `/dev/design-system`.
11. Os mocks são validados pelos esquemas de `@sl/contracts`.
12. `src/app/layout.tsx` mantém `await connection()`, e o `ThemeProvider` recebe o nonce.
13. Nenhum arquivo fora da lista permitida foi alterado (o scope guard do Claude vai verificar).

## 14. Testes obrigatórios

Execute e cole o resumo da saída no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
WEB_PORT=3200 pnpm --filter @sl/web test:e2e
```

**Vitest + Testing Library.** Cobertura mínima:
- recolher/expandir a sidebar e a persistência do estado;
- filtro do menu por permissão (3 perfis);
- troca de unidade;
- abertura da palette por atalho;
- alternância de tema;
- `DataTable` (ordenar, filtrar, paginar);
- `FormField` exibindo erro;
- `StatusBadge` com o mapa de tons;
- `format.ts` (BRL, data, CPF mascarado);
- validação dos mocks pelos esquemas.

**Playwright:**
- smoke de `/dashboard` e `/dev/design-system` em 375x812, 768x1024 e 1440x900, nos temas claro e escuro;
- capturas em `apps/web/e2e/__screenshots__/T-0001/`;
- checagem axe nas duas rotas;
- as verificações existentes de CSP e 404 continuam passando.

Não declare um teste aprovado sem tê-lo executado.

## 15. Relatório de entrega — `.ai/handoffs/T-0001-codex.md`

1. Resumo do que foi entregue
2. Arquivos criados/alterados (lista completa)
3. Componentes (tabela: componente | caminho | variantes | testes)
4. Decisões de design e justificativas
5. Resultado de cada comando da seção 14 (comando | resultado | nº de testes)
6. Capturas de tela (caminhos)
7. Desvios do escopo (se houver) e o motivo
8. Limitações e pendências conhecidas
9. Solicitações ao Claude (dependências, contratos, endpoints, ajustes de configuração)
10. Riscos percebidos (segurança, LGPD, acessibilidade, desempenho)
