# T-0055 — Revisão do Claude (rodada 1, 02/12/2026)

**Parecer:** aprovada, com o E2E de ponta a ponta.

- **Base:** a T-0059, a T-0057 e a T-0053 revisadas (`a49666b`).
- **Escopo:** `scope-guard --base feature/claude-T-0053-integracao` com os 6 arquivos, todos no escopo.
  - No arquivo que já existia, o mínimo: o botão entra ao lado de "Atualizar" em `features/fiscal/list.tsx`.
  - O resto são arquivos novos ou do mock: `features/fiscal/accounting-export.tsx`, `mocks/fiscal/data.ts` e os testes
    em `tests/fiscal/**`.
- **Segurança e LGPD:**
  - o botão só aparece com `fiscal.export` de rede, e a API confere de novo;
  - o pacote vem inteiro da fachada, com o nome da API, e a tela não o abre nem o mostra;
  - antes de baixar, a tela avisa que o pacote traz o CPF ou o CNPJ do tomador e pede o envio só ao escritório de
    contabilidade, por um canal seguro;
  - uma trava impede dois pedidos ao mesmo tempo, e a resposta de um diálogo fechado ou de uma tela desmontada é
    descartada;
  - as recusas (o limite por hora, o pacote grande e o mês que não começou) aparecem como mensagens claras.
- **Web:** lint, `typecheck`, `prettier --check` e testes verdes na branch da T-0058, que reúne as cinco tarefas: 159 arquivos e 2.858 testes (contratos 281, API 1.426).
- **E2E com dados simulados:** 278 de 278 (build de produção, porta 3191). Os E2E com mocks acharam, e o Claude corrigiu: o `aria-label` em `div` sem papel nos gráficos do painel (`role="group"`), o teste antigo "sem números inventados" do Dashboard (o painel traz valores da API) e a troca de unidade, que passou a ver também a opção do filtro do painel.
- **E2E de ponta a ponta** (`e2e/fiscal-export-real.spec.ts`, projeto `fullstack-fiscal-export`, no `sl_integ_test`,
  web 3191 e API 3391): verde. A rede de demonstração tem um CNPJ alfanumérico, e o nome do arquivo aceita `[0-9A-Z]{14}`.
  - cobre o botão na tela fiscal, o diálogo com os CNPJs da rede e o mês anterior sugerido, e o download do pacote
    de verdade, com o nome da API e os bytes de um ZIP;
  - roda o axe e a conferência de rolagem horizontal com o diálogo aberto, em 375, 768 e 1440 px, claro e escuro.
- **Fica para depois:** a conferência das planilhas do pacote com notas emitidas (coberta nos testes da API,
  `test/fiscal/fiscal-accounting-export.e2e.test.ts`).

- **E2E de ponta a ponta em fila:** os sete specs das telas de 02/12 entram como o administrador, e cada login gasta um passo
  TOTP diferente (30 s). Em paralelo com os outros, o `multiunit` passou dos 180 s esperando a vez. Agora eles rodam numa
  fila (`fullstack-saas` → `imports` → `dashboard` → `fiscal-export` → `intercompany` → `purchase-suggestions` → `calendar`),
  depois do `multiunit` e do `notifications`: 26 de 26 na última rodada, e os outros projetos verdes na rodada completa.
