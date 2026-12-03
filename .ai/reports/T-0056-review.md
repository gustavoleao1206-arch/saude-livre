# T-0056 — Revisão do Claude (rodada 1, 02/12/2026)

**Parecer:** aprovada, com as leituras do acerto na API fictícia dos E2E e o E2E de ponta a ponta.

- **Base:** a T-0053 e a T-0055 revisadas (`58993d6`).
- **Escopo:** `scope-guard --base feature/claude-T-0055-integracao` com os 15 arquivos, todos no escopo.
  - Nos arquivos que já existiam, o mínimo:
    - o link "Acerto entre CNPJs" no menu do Financeiro, só com `finance.read` de rede (`features/sales/shared.tsx`);
    - o cartão da chave da rede e da taxa nas configurações do Financeiro;
    - nos títulos de origem `intercompany`, "Ver o acerto" e nada de "Alterar" ou "Excluir" (`features/finance/titles.tsx`).
  - O resto são arquivos novos: `/financeiro/acerto-entre-cnpjs`, `features/finance/intercompany/**`, as massas em
    `mocks/intercompany/**` e os testes em `tests/finance/intercompany/**`.
- **Segurança e LGPD:**
  - a página só abre com `finance.read` de rede; uma permissão só da unidade não basta, e a API confere de novo;
  - "Quem fechou" mostra o usuário pelo id (ou "Sistema"), nunca o nome, e um teste garante que um nome recebido
    não aparece;
  - o fechamento só aparece com `closable` e a permissão de rede, com o vencimento e a confirmação do efeito;
  - o estorno depende só de `closing.can.reverse` (a API decide a permissão, a autoria e a situação dos títulos) e
    pede o motivo (3 a 500 caracteres);
  - a configuração manda só a chave ou só a taxa, sempre com a versão lida, e o conflito recarrega os valores.
- **Ajuste do Claude:** a API fictícia dos E2E com mocks passa a responder as leituras do acerto (`settings`,
  `entries`, `balances`, `closings`) pelas massas do Codex. As configurações do Financeiro, que os E2E com mocks já
  visitam, mostram o cartão novo.
- **Web:** lint, `typecheck`, `prettier --check` e testes verdes na branch da T-0058, que reúne as cinco tarefas: 159 arquivos e 2.858 testes (contratos 281, API 1.426).
- **E2E com dados simulados:** 278 de 278 (build de produção, porta 3191). Os E2E com mocks acharam, e o Claude corrigiu: o `aria-label` em `div` sem papel nos gráficos do painel (`role="group"`), o teste antigo "sem números inventados" do Dashboard (o painel traz valores da API) e a troca de unidade, que passou a ver também a opção do filtro do painel.
- **E2E de ponta a ponta** (`e2e/intercompany-real.spec.ts`, projeto `fullstack-intercompany`, no `sl_integ_test`,
  web 3191 e API 3391): verde. Antes, a formatação do `features/finance/titles.tsx` (alterado pela T-0056) estava fora do Prettier; o Claude formatou.
  - cobre o cartão nas configurações do Financeiro, o link no menu e as três abas da API real;
  - roda o axe e a conferência de rolagem horizontal em cada aba, em 375, 768 e 1440 px, claro e escuro;
  - só leituras: a chave da rede e a taxa ficam como estão, porque os outros E2E de ponta a ponta (a transferência do
    M10) usam a mesma rede.
- **Fica para depois:** o fechamento e o estorno de ponta a ponta pela tela, cobertos nos testes da API
  (`test/commerce/intercompany.e2e.test.ts`) e nos de componente.

- **E2E de ponta a ponta em fila:** os sete specs das telas de 02/12 entram como o administrador, e cada login gasta um passo
  TOTP diferente (30 s). Em paralelo com os outros, o `multiunit` passou dos 180 s esperando a vez. Agora eles rodam numa
  fila (`fullstack-saas` → `imports` → `dashboard` → `fiscal-export` → `intercompany` → `purchase-suggestions` → `calendar`),
  depois do `multiunit` e do `notifications`: 26 de 26 na última rodada, e os outros projetos verdes na rodada completa.
