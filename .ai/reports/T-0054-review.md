# T-0054 — Revisão do Claude (rodada 1, 02/12/2026)

**Parecer:** aprovada, com um ajuste de acessibilidade do Claude e o E2E de ponta a ponta.

- **Base:** as tarefas anteriores revisadas (`237c73d`).
- **Escopo:** `scope-guard` com os 7 arquivos, todos no escopo.
  - No arquivo que já existia, o mínimo: o botão "Sugestão de compra" ao lado de "Novo pedido", com a mesma regra
    (`features/purchases/list.tsx`).
  - O resto são arquivos novos: `/compras/sugestao`, `features/purchases/suggestions/**` e os testes em
    `tests/supplies/suggestions/**`.
- **Segurança e regras:**
  - a página e o botão só com `purchases.write` na unidade ativa, e a API confere de novo;
  - a conta vem da API, e a tela só calcula as doses das embalagens escolhidas (`draftDoses`);
  - o preço vai como texto decimal do contrato, sem passar por `number`;
  - só entram no rascunho as apresentações com embalagem e preço, e o pedido nasce como **rascunho**, com o aviso
    das alçadas: nada é aprovado nem enviado sozinho;
  - nenhum campo vai para a URL nem para o armazenamento do navegador.
- **Ajuste do Claude:** os atalhos de cobertura tinham `aria-label` numa `div` sem papel (o axe recusa). Agora
  `role="group"`.
- **Web:** lint, `typecheck`, `prettier --check` e testes verdes na branch da T-0058, que reúne as cinco tarefas: 159 arquivos e 2.858 testes (contratos 281, API 1.426).
- **E2E com dados simulados:** 278 de 278 (build de produção, porta 3191). Os E2E com mocks acharam, e o Claude corrigiu: o `aria-label` em `div` sem papel nos gráficos do painel (`role="group"`), o teste antigo "sem números inventados" do Dashboard (o painel traz valores da API) e a troca de unidade, que passou a ver também a opção do filtro do painel.
- **E2E de ponta a ponta** (`e2e/purchase-suggestions-real.spec.ts`, projeto `fullstack-purchase-suggestions`, no
  `sl_integ_test`, web 3191 e API 3391): verde. Ele achou rolagem horizontal em 375 px: a regra do Turbopack (`"*.css"` como `"*.css"`, em `next.config.ts`) trata também os `.module.css` como globais, e a tabela ficava sem classe. O Claude trocou o CSS Module por um CSS global com nomes únicos (`suggestions-table.css`, classes `purchase-suggestions-*`). A sessão pode abrir já em Fortaleza, e a troca de unidade só acontece quando precisa.
  - na unidade de Fortaleza, que os outros specs de ponta a ponta não usam (o `PUT /stock/minimums` substitui os
    mínimos da unidade);
  - cobre a vacina nova com o mínimo de 20 doses, a conta em texto, a embalagem sugerida (2 de 10 doses), o erro da
    cobertura fora de 7 a 180 dias, o fornecedor pela busca e o rascunho do pedido conferido pela API;
  - roda o axe e a conferência de rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
- **Fica para depois:** guardar a cobertura na URL (opcional no prompt; a tela não guarda).

- **E2E de ponta a ponta em fila:** os sete specs das telas de 02/12 entram como o administrador, e cada login gasta um passo
  TOTP diferente (30 s). Em paralelo com os outros, o `multiunit` passou dos 180 s esperando a vez. Agora eles rodam numa
  fila (`fullstack-saas` → `imports` → `dashboard` → `fiscal-export` → `intercompany` → `purchase-suggestions` → `calendar`),
  depois do `multiunit` e do `notifications`: 26 de 26 na última rodada, e os outros projetos verdes na rodada completa.
