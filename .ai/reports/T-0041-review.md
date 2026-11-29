# T-0041 — Revisão (Claude)

- **Tarefa:** o menu dos pacotes. "Pacotes · Relatórios" vai para Gestão › Relatórios, e "Pacotes · Demanda para compras" vira uma aba de Pacotes. Pedido do proprietário de 28/11/2026.
- **Branch:** `feature/codex-T-0041-menu-pacotes-relatorios`, a partir da `feature/claude-m12-relatorios` (`a4025b4`).
- **Parecer:** **aprovada na rodada 1.** Codex `9bb1881`; os testes do Claude em `fd93935`; merge `cf5d677`.

## Revisado

| Item | Resultado |
|---|---|
| Escopo | 11 arquivos, todos em `.ai/scope/T-0041.json` |
| Menu | saem os dois itens. "Pacotes" aparece com `packages.read`, `stock.read`, `sales.read` ou `reports.read`; o Aplicador e o Financeiro não perdem a Demanda |
| Abas | links em `nav aria-label="Pacotes"`, com `aria-current="page"` na ativa (sem `role="tablist"`). Catálogo e Termo pedem `packages.read`; a Demanda, as permissões de antes. Alvos de 44 px |
| Sem `packages.read` | `/pacotes` vai direto para a Demanda (`router.replace`), sem carregar o catálogo |
| `/pacotes/relatorios` | `await requireSession()` e o redirecionamento para `/relatorios/pacotes` (o `return null` atende ao teste das páginas protegidas). A tela antiga e o `ReportContent` saíram. A Demanda ficou |
| Atalho | "Relatórios dos pacotes em Gestão › Relatórios", só com `reports.read` |
| API, contratos e permissões | sem mudança |

## Ajustes do Claude
- `src/mocks/mocks.test.ts`: o menu da Recepção e do Aplicador sem os itens antigos. Era pedido do Codex; o arquivo estava fora do escopo dele.
- `e2e/packages-complete.spec.ts`: a Demanda como aba ativa, com axe e largura, e o endereço antigo levando a `/relatorios/pacotes`.

## Testes (executados pelo Claude)
- **Web:** lint e tipos limpos; **2.221 de 2.221**.
- **E2E com mocks no build de produção** (`CI=1`): **262 passaram e 1 foi instável**.
  - O instável é o axe de uma tela do financeiro (`commerce-4b`, tema escuro, 1440 px). Ele passou na segunda tentativa e não envolve os pacotes.
