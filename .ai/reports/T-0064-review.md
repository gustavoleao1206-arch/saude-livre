# T-0064 — Revisão do Claude (rodada 1, 03/12/2026)

**Parecer:** aprovada na rodada 1. A base é a `feature/claude-cartao-adicionar` (contratos 0.39.1,
`vaccinationCardSlotDose`).

## O pedido

> "Verifique se no cartão de vacina ao cadastrar a vacina aparece o campo só para clicar e adicionar, caso não apareça
> crie essa opção."

Não aparecia: a dose de outro local só entrava pelo botão "Registrar dose de outro local", escolhendo a vacina numa
lista de todo o catálogo. A grade do cartão não tinha nenhuma ação.

## Escopo

`scope-guard --base feature/claude-cartao-adicionar`: 6 arquivos, todos no escopo de `.ai/scope/T-0064.json`.
- **Alterados:** `vaccination-card.tsx`, `external-doses.tsx`, `history.tsx` e `print.css`.
- **Novos:** `tests/applications/vaccination-card-add.test.tsx` (9 testes) e o relatório do Codex.

## O que foi aprovado

- **O botão "Adicionar"** só nos espaços vazios das duas páginas, e só quando a tela passa `onAdd`. O histórico passa
  `onAdd` só com `applications.write`, a mesma regra do "Registrar dose de outro local".
  - O nome acessível é "Adicionar dose: {linha} · {espaço}". Ele começa pelo texto visível, como pede o WCAG 2.5.3.
  - A impressão não passa `onAdd`, e o `print.css` esconde `.vaccine-card-add` em `@media print`. O `print.css` também
    vale na tela do histórico, então o Ctrl+P do navegador não imprime o botão.
- **O formulário preenchido:**
  - o título é "Adicionar dose ao cartão", e a descrição diz a linha e o espaço;
  - a lista mostra só as vacinas ativas da linha: uma vem escolhida; várias ficam para um clique, com a busca valendo;
    nenhuma vem como "Vacina fora do catálogo", com o nome e a linha do cartão;
  - a dose vem de `vaccinationCardSlotDose`, editável;
  - o foco vai para a data, que só vem preenchida em "Ao nascer", com o nascimento;
  - o local e a origem ficam nos padrões de hoje, editáveis.
- **O catálogo carregando ou com erro** trava o "Registrar dose": a falha da leitura não vira "nenhuma vacina na
  linha". O preenchimento automático roda uma vez e não desfaz a escolha da pessoa.
- **Sem `slot`**, o formulário fica igual ao de antes.
- **Ao salvar**, o fluxo de sempre: `recordExternalDose`, recarregar e fechar. A dose aparece no espaço pelo
  `placeOnVaccinationCard`.

## Segurança e LGPD

- Nenhum dado de saúde em URL, console ou storage (o teste do caminho completo confere).
- Nenhuma escrita nova: a dose usa a rota de sempre, `POST /patients/:id/external-doses`, auditada.
- Nenhum envio ao DataSUS. A dose de outro local nunca vai para a RNDS (decisão L9, `.ai/architecture/M08-datasus.md`).

## Acessibilidade

- O botão é de texto, com nome acessível completo e foco visível.
- O foco vai para a data ao abrir e volta ao botão ao fechar (teste do Codex).
- O botão quebra a linha dentro do espaço e não corta o texto a 375 px.

## E2E (Claude)

`e2e/applications-real.spec.ts`, "no cartão, o administrador clica em Adicionar no espaço vazio e registra a dose
digitando só a data", a 375 px:
- o espaço "Febre Amarela · 1ª dose", ocupado, não tem botão;
- a página não rola na lateral;
- "Adicionar dose: Febre Amarela · 2ª dose" abre o diálogo com a dose "2ª dose" e o foco na data;
- digitar só a data e salvar grava a dose com a rede pública e o cartão de vacinas;
- o espaço passa a mostrar "Outro local" e a data, e perde o botão.

## Verificação

- **Na worktree do Codex:** os 7 arquivos de testes de aplicações (99 testes), os tipos e o lint passaram.
- **Relatório do Codex:** web com 169 arquivos e 3.019 testes, lint, tipos e prettier. O E2E não rodou na sandbox dele,
  que não abre portas.

## Resultado

Verificação depois da junção (`feature/claude-cartao-adicionar`, com o E2E novo):
- **`pnpm check --e2e`, no `sl_integ_test`:**
  - contratos 337, web 3.019 (169 arquivos) e API 1.555 (30 ignorados);
  - OpenAPI em dia, scope guard, gitleaks e auditoria;
  - E2E com mocks: 281 de 281.
- **E2E de ponta a ponta até o `fullstack-applications`, no `sl_integ_test`:** 60 de 60, com o "Adicionar" a 375 px.
- **Revisão visual:** fotos da grade e do diálogo a 375 px, tiradas no E2E e não gravadas no Git.
  - O botão cabe em cada espaço, e a página não rola na lateral.
  - O diálogo abre com o foco na data.
  - O catálogo da demonstração não marca nenhuma vacina na linha da febre amarela. Por isso o diálogo veio com
    "Vacina fora do catálogo", o nome e a linha preenchidos.
