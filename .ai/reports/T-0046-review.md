# T-0046 — Revisão do Claude (rodada 1, 29/11/2026)

**Parecer:** aprovada.

## O que foi conferido

- **Escopo:** `node scripts/scope-guard.mjs --files <17 arquivos> --branch feature/codex-T-0046-telas-multiunidade` aprovou os 17 arquivos no escopo da T-0046.
  - O guarda sem `--files` acusa os commits do Claude (contratos, API), porque a branch parte da `feature/claude-m10-m14-m15-analise`, e não do `develop`.
- **Verificações, rodadas pelo Claude na worktree:**
  - `pnpm --filter @sl/web lint`, `typecheck` e `prettier --check`: verdes;
  - `pnpm --filter @sl/web test`: 116 arquivos, **2.337 testes** aprovados, 43 deles novos;
  - E2E: ver a seção 3.
- **Conferência cega:**
  - o detalhe e a lista não mostram `dosesSent` enquanto a transferência está às cegas (`blindTransfer`);
  - a tela também esconde os itens do pedido e as observações, para não dar pistas;
  - nenhuma soma do enviado é reconstruída.
  - **Achado, corrigido na API pelo Claude:** a `dispatchNote` ainda vinha na resposta para quem confere, e ela pode trazer quantidades digitadas. Agora volta nula às cegas, como o enviado. O teste de ponta a ponta da API confere.
- **Ações por `transfer.can`:** cada botão aparece só com o seu `can`, e a API confere de novo.
- **Caixa de outra unidade:**
  - busca pela pessoa e pelo número na unidade ativa, com o aviso de auditoria e sem CPF;
  - formulário próprio de pagamento pelo `SalePaymentCreateRequestSchema`, com o valor limitado ao saldo;
  - `pay` com a unidade ativa do caixa e `printPaymentReceipt` com o `Receipt` existente;
  - `cash.session_required` aparece com o link para o caixa;
  - uma falha na impressão não repete o pagamento.
- **Segurança e LGPD:** nada de `console`, de `dangerouslySetInnerHTML` nem de armazenamento local; nenhum CPF nas telas novas; os testes usam dados sintéticos e trocam as fachadas no próprio arquivo, sem mocks compartilhados.
- **Acessibilidade:** axe nas telas e nos formulários novos, nos temas claro e escuro, nos testes de componente.
  - O contraste não é medido no jsdom; fica para o navegador.

## Pontos levantados pelo Codex

1. **E2E e revisão visual** (375, 768 e 1440 px): o sandbox bloqueou. Ver a seção 3.
2. **Alertas da transferência na visão geral do estoque:** ficam para depois, com a entidade nova no contrato. A aba "A receber" cobre o caso por ora.
3. **Destino do pedido:** não muda no envio. O contrato não tem `toUnitId` no envio do pedido, por decisão: o pedido é do destino.

## 3. E2E

**Suíte com mocks no build de produção** (`CI=1 WEB_PORT=3210`, na worktree do Codex):
- 264 passaram, 3 instáveis e 1 falhou;
- a falha (`packages.spec.ts:114`, a largura de `/vendas/precos` a 1440 px, que a T-0046 não toca) estourou o tempo de 8 s sob a carga da suíte inteira;
- rodado sozinho, o mesmo teste passou na worktree do Codex e na branch sem as telas novas. É instabilidade de tempo, não efeito da T-0046.
- A primeira tentativa não chegou a rodar: o `NODE_ENV` de desenvolvimento do `.env`, carregado no shell, quebra o `next build`. Os E2E rodam sem carregar o `.env`.

**E2E de ponta a ponta** (`e2e/multiunit-real.spec.ts`, projeto `fullstack-multiunit`; feito na integração, 29/11):
- rodou contra a API real no `sl_m10_test`, no build de produção, com a web na 3192 e a API na 3392;
- 14 de 14 passaram: o primeiro acesso do administrador e os 4 testes do M10;
- cobre o envio pela tela, o recebimento cego (nenhum "Enviado:" para quem confere), a diferença resolvida pelo administrador e o caixa da REC recebendo a venda da MCZ, com o recibo nº 1 da REC;
- os saldos do lote são conferidos no razão: MCZ 10 → 7 e REC 2 → 3;
- em 10 estados das telas novas, rodam o axe (WCAG 2.2 AA) e a conferência de rolagem horizontal, em 375, 768 e 1440 px e nos temas claro e escuro.

Fica para depois: as rotas da transferência na API fictícia dos E2E com mocks.
