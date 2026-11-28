# T-0041 — Menu dos pacotes: os relatórios em Gestão › Relatórios e a Demanda como aba de Pacotes

## Contexto

O proprietário mandou, em 28/11/2026, dois prints do menu lateral, com estas frases:
- **"Pacotes · Relatórios":** "este campo deverá estar dentro de relatórios no módulo de gestão";
- **"Pacotes · Demanda para compras":** "esta aba fica dentro de pacotes".

O relatório dos pacotes já existe no catálogo do M12 (T-0040): é `/relatorios/pacotes`, o código `packages`, com a mesma API (`GET /package-reports/summary`) e a exportação. Esta tarefa **só mexe no menu e nas telas**. Não mexe na API, nos contratos nem nas permissões das rotas.

Escopo: `.ai/scope/T-0041.json`. Sem commits, sem rede e sem dependências novas.

## 1. O menu (`config/navigation.ts`)

- **Saem** os itens "Pacotes · Relatórios" (`/pacotes/relatorios`) e "Pacotes · Demanda para compras" (`/pacotes/demanda`).
- **"Pacotes" (`/pacotes`) passa a aparecer** para quem tem `packages.read` **ou** uma das permissões que davam acesso à Demanda: `stock.read`, `sales.read` ou `reports.read`.
  - **Por quê:** hoje o Aplicador e o Financeiro abrem a Demanda por `stock.read`, sem `packages.read`. Eles não podem perder o caminho.
- "Gestão › Relatórios" (`/relatorios`) continua como está.

## 2. As abas da tela Pacotes

- **A navegação interna** (`nav aria-label="Pacotes"`, em `features/packages/shared.tsx`) vira **abas**, com a aparência de abas e a da página atual destacada.
  - São links entre páginas: use `nav` com links e `aria-current="page"` na aba ativa, **não** `role="tablist"`.
  - Teclado e foco visível como nas outras telas. Alvos de pelo menos 24 px.
- **As abas, cada uma com a permissão de antes:**
  - **Catálogo** (`/pacotes`) e **Termo do pacote** (`/pacotes/termo`): `packages.read`;
  - **Demanda para compras** (`/pacotes/demanda`): `stock.read`, `sales.read` ou `reports.read`.
- **A Demanda** abre dentro da mesma moldura de Pacotes (o mesmo título e as mesmas abas), com a aba "Demanda para compras" ativa. O conteúdo é o de hoje (`DemandContent`).
- **Sem `packages.read`:** quem entra em `/pacotes` e tem uma das permissões da Demanda vai direto para `/pacotes/demanda` (`router.replace`) e vê só as abas que pode abrir. Quem não tem nenhuma das duas continua vendo o aviso de acesso.
- **No lugar do link "Relatórios"**, um atalho discreto, visível com `reports.read`: "Relatórios dos pacotes em Gestão › Relatórios", que leva a `/relatorios/pacotes`. Não repita a tela do relatório.

## 3. `/pacotes/relatorios`

- **A tela antiga sai.** A página redireciona para `/relatorios/pacotes`, para os links guardados continuarem valendo.
- **O teste `src/lib/security/protected-pages.test.ts` vale para ela:** um Server Component `async` com `export const metadata = { title: "…" }` e `await requireSession()` **antes do primeiro `return`**. O `redirect()` do Next lança e não conta como `return`, então mantenha um `return` depois dele, ou renderize `SessionSync` com um link para o novo endereço. Veja `apps/web/AGENTS.md`.
- Tire o componente do relatório antigo (`ReportContent` e o modo relatório de `PackageReportsPage`) e os testes dele. Mantenha `DemandContent` e os testes da Demanda.

## 4. Testes

- Atualize `tests/packages/**` e os testes do shell (`components/shell/*.test.tsx`), se eles conferem os itens do menu:
  - o menu sem os dois itens;
  - "Pacotes" visível para o Aplicador e o Financeiro;
  - as abas por permissão, com `aria-current`;
  - o Aplicador indo direto para a Demanda;
  - o atalho para `/relatorios/pacotes`.
- Os E2E (`e2e/**`) são do Claude. Ele atualiza `e2e/packages-complete.spec.ts` depois.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
```

**Relatório:** `.ai/handoffs/T-0041-codex.md`, com:
- os arquivos alterados;
- as decisões de interface;
- "Solicitações ao Claude", se houver.
