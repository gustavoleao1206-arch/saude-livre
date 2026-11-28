# T-0041 — Menu e abas de Pacotes

## Entrega

Menu consolidado em **Pacotes**, acessível com `packages.read`, `stock.read`, `sales.read` ou `reports.read`. Os itens independentes de relatório e demanda foram removidos. Gestão › Relatórios permanece como estava.

## Arquivos alterados

- `apps/web/src/config/navigation.ts`: remove as duas entradas antigas e amplia a visibilidade de Pacotes.
- `apps/web/src/features/packages/shared.tsx`: navegação com aparência de abas, permissões individuais, estado ativo e atalho para Gestão › Relatórios.
- `apps/web/src/features/packages/catalog.tsx`: encaminha quem só pode ler Demanda com `router.replace`, sem montar/carregar o catálogo.
- `apps/web/src/features/packages/reports.tsx`: mantém apenas `PackageDemandPage`, os filtros da demanda e `DemandContent`; remove `ReportContent` e o modo relatório antigo.
- `apps/web/src/app/(app)/pacotes/demanda/page.tsx`: usa a Demanda na moldura comum de Pacotes.
- `apps/web/src/app/(app)/pacotes/relatorios/page.tsx`: Server Component assíncrono com metadata, `await requireSession()` e redirecionamento para `/relatorios/pacotes`; mantém `return null` após `redirect()` para o teste estrutural de páginas protegidas.
- `apps/web/src/components/shell/app-shell.test.tsx`: verifica menu consolidado para administrador, Aplicador e Financeiro.
- `apps/web/tests/packages/complete.test.tsx`: remove testes da tela antiga e cobre permissões isoladas e filtros da Demanda.
- `apps/web/tests/packages/navigation.test.tsx`: cobre visibilidade por permissão, aba ativa, foco por teclado, atalho, encaminhamento de Aplicador/Financeiro, ausência de carga do catálogo e estados sem acesso.
- `apps/web/tests/packages/redirect.test.ts`: verifica que o redirecionamento legado aguarda a sessão e não ocorre se a sessão for recusada.
- `.ai/handoffs/T-0041-codex.md`: este relatório.

## Decisões de interface

- As abas continuam sendo links dentro de `nav aria-label="Pacotes"`; somente o endereço atual recebe `aria-current="page"`. Não há `role="tablist"` nem mudança do comportamento nativo do teclado.
- Abas com altura mínima de 44 px, quebra de linha em telas estreitas, borda inferior e fundo na seleção, cores dos tokens existentes e foco visível. Nenhuma animação nova.
- Catálogo e Termo exigem `packages.read`; Demanda exige uma das permissões `stock.read`, `sales.read` ou `reports.read`. A permissão de gestão dos formulários foi preservada.
- Demanda usa o título principal “Pacotes” e mantém “Demanda para compras” como subtítulo do conteúdo, com os mesmos filtros e tabela existentes.
- Durante o encaminhamento de `/pacotes`, exibe “Abrindo Demanda para compras…” como status, sem mostrar aviso de bloqueio nem carregar o catálogo.
- O atalho “Relatórios dos pacotes em Gestão › Relatórios” fica fora das abas, em texto discreto sublinhado com alvo mínimo de 24 px, e só aparece com `reports.read`.
- A tela M12, as fachadas de dados, APIs, contratos e permissões das rotas não foram alterados. Nenhuma dependência nova, acesso à rede ou commit.

## Validação

- Testes direcionados: **51 aprovados**, em quatro arquivos (`navigation`, `redirect`, `complete` e `app-shell`).
- `pnpm --filter @sl/web typecheck`: **aprovado** após corrigir a tipagem de duas consultas dos novos testes do shell.
- `pnpm --filter @sl/web lint`: **aprovado**.
- `pnpm --filter @sl/web test`: **2.220 aprovados e 1 reprovado**, em 111 arquivos (110 aprovados). Única falha: expectativa antiga de menu em `src/mocks/mocks.test.ts:33`, detalhada em “Solicitações ao Claude”. Os testes de páginas protegidas passaram.
- `node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0041`: **aprovado**, 11 arquivos dentro do escopo.
- `git diff --check`: **aprovado**.
- Os E2E não foram alterados nem executados nesta entrega; a tarefa atribui a atualização de `e2e/packages-complete.spec.ts` ao Claude.
- Não foi feita inspeção visual em navegador; as verificações de navegação e foco foram executadas em Testing Library.

## Solicitações ao Claude

1. Atualizar `apps/web/src/mocks/mocks.test.ts`, teste “filtra os três perfis sem alterar contratos” (linhas 27–45). Ele ainda exige os itens removidos, causando a falha da suíte completa. O arquivo não está nos caminhos permitidos por `.ai/scope/T-0041.json` e foi preservado. Expectativas novas:
   - Recepção: `["dashboard", "patients", "appointments", "sales", "packages", "crm"]`.
   - Aplicador: `["dashboard", "appointments", "applications", "packages", "catalog", "stock"]`.
2. Atualizar e executar os E2E de Pacotes, conforme previsto na tarefa, incluindo a Demanda como aba e o destino legado de relatórios.
