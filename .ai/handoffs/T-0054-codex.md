# T-0054 — Sugestão de compra (M14b)

## Entrega

Implementada a rota `/compras/sugestao` com `requireSession()`, `SessionSync` e exigência de `purchases.write` na unidade ativa. O cliente também aplica a permissão pelo componente existente `SupplyPage`. Na lista de pedidos, a única alteração é o botão **Sugestão de compra**, ao lado de **Novo pedido**, sob a mesma permissão.

A tela inclui:

- Unidade ativa, cobertura padrão de 30 dias, validação pelo contrato e atalhos 15/30/60/90.
- Todas as colunas solicitadas, sugestões zero no fim e explicação textual dos componentes da conta, arredondamento da necessidade e mínimo de zero.
- Tabela com `caption`, cabeçalhos semânticos e cartões por consulta de contêiner até 1.100 px. Uma única árvore de campos evita entradas duplicadas no celular; textos podem quebrar sem criar uma largura mínima para a página.
- Apresentações com fabricante, doses por embalagem, embalagens sugeridas editáveis, preço em reais e doses calculadas com `draftDoses`.
- Busca com atraso de 300 ms e paginação dos fornecedores ativos; seleção preservada quando a busca muda.
- Previsão e observações opcionais, resumo de itens/doses e aviso exato das alçadas. Criação por `suggestionDraft` + `createPurchasesData(session).create`, seguida de navegação ao detalhe.
- Erros de contrato/API no resumo e nos campos identificados, foco no resumo após falha de envio e preservação das entradas. Erros de itens são associados à apresentação correta mesmo após filtrar linhas.
- Carregamento com área mínima reservada, erro com **Tentar de novo** e estado vazio solicitado. Envios repetidos são bloqueados durante a criação.

## Decisões

- Só apresentações com quantidade positiva e preço preenchido entram no rascunho. Preço vazio exclui a apresentação; preço preenchido inválido impede o envio. A tela explica isso e que as apresentações são alternativas, evitando incluir automaticamente todas elas. Quantidade zero também exclui a linha.
- A entrada monetária segue o padrão brasileiro já existente, aceita até quatro casas decimais e é convertida para texto decimal do contrato, sem conversão monetária para `number`.
- A conta e as sugestões vêm da fachada; o frontend não recalcula a regra de reposição. Apenas calcula as doses das embalagens escolhidas.
- Edições são preservadas ao mudar a cobertura e após falhas. Ao trocar unidade, o componente existente remonta o formulário e limpa o rascunho. Respostas antigas da consulta não substituem resultados atuais; uma criação encerrada após desmontagem não provoca navegação.
- Nenhum campo é persistido na URL ou em storage. O parâmetro opcional `coverageDays` não foi implementado na URL.
- Foram reutilizados os componentes e tokens existentes, incluindo a regra global de movimento reduzido. A expansão da conta usa `details`/`summary` nativos.

## Arquivos

- `apps/web/src/app/(app)/compras/sugestao/page.tsx`
- `apps/web/src/features/purchases/list.tsx` — apenas o botão autorizado.
- `apps/web/src/features/purchases/suggestions/page.tsx`
- `apps/web/src/features/purchases/suggestions/table.tsx`
- `apps/web/src/features/purchases/suggestions/table.module.css`
- `apps/web/tests/supplies/suggestions/page.test.tsx`
- Este relatório.

Fachadas, contratos, infraestrutura, dependências e arquivos de segurança não foram alterados. Sem commits ou acesso à rede. Início conferido em 02/12/2026 às 14h39 de Maceió, após o limite de 12h54.

## Validação executada

| Comando | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado. |
| `pnpm --filter @sl/web typecheck` | Aprovado, incluindo geração de tipos de rotas. |
| `pnpm --filter @sl/web exec vitest run tests/supplies/suggestions` | 23 testes aprovados. |
| `pnpm --filter @sl/web test` | 2.836 testes aprovados em 157 arquivos. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Falhou apenas em `apps/web/src/features/finance/titles.tsx`, arquivo preexistente e fora do escopo. |
| Prettier direcionado aos seis arquivos de código/teste alterados | Aprovado. |
| `git diff --check` | Aprovado. |

Os testes novos substituem as três fachadas com `vi.mock`. Cobrem rota e botão por permissão, unidade ativa, cobertura válida/inválida, números e explicação da conta, caption/rótulos/foco, seleção de linhas, corpo da criação, navegação, erros `supplier.inactive` e `catalog.product_inactive`, erro por item, limite de 50 itens, busca de fornecedor, carregamento/erro/vazio, respostas atrasadas, troca de unidade e bloqueio de envio duplicado. As funções `suggestionDraft` e `draftDoses` reais são mantidas no mock parcial da fachada para exercitar a integração com o contrato.

A suíte global emite avisos de `vite-tsconfig-paths` e de `HTMLCanvasElement.getContext` indisponível no JSDOM, sem falhas. Os testes de foco/expansão verificam foco no `summary` e ativação por clique: o JSDOM não simula a ativação nativa de `summary` por Enter.

## Fora desta entrega / solicitações ao Claude

- E2E não executado nem alterado, conforme a divisão explícita da T-0054. Não houve validação visual em navegador; conferir desktop, celular, zoom e teclado nativo na etapa E2E do Claude.
- Corrigir a formatação preexistente de `apps/web/src/features/finance/titles.tsx` na tarefa responsável por financeiro, para liberar o Prettier global. Esse arquivo não foi modificado nesta entrega.
- Nenhuma dependência nova solicitada.
