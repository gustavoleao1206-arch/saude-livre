# T-0065 — Revisão do Claude (rodada 1, 04/12/2026)

**Parecer:** aprovada na rodada 1. A base é a `feature/claude-conferencia-estoque` (contratos 0.40.0, ADR-0038).

## O pedido

> "Isso mesmo minha preocupação é o estoque físico não bater com o do sistema"

O proprietário escolheu "As duas de uma vez":
- a conferência do dia, com os avisos ao gerente e o lembrete de contar;
- o controle do frasco multidose aberto.

A API, os contratos, a fachada e a API fictícia vieram antes. A T-0065 fez as telas.

## Escopo

`scope-guard --base HEAD`: 14 arquivos, todos no escopo de `.ai/scope/T-0065.json`.
- **Alterados:**
  - `inventories.tsx`, `overview.tsx`, `lot-actions.tsx` e `shared.tsx` (estoque);
  - `settings.tsx` (central de avisos);
  - `flow.tsx` (aplicação);
  - os testes de tela da central, da aplicação e dos avisos de transferência.
- **Novos:**
  - `daily-check.tsx` e `open-vials.tsx`;
  - `tests/stock/daily-check.test.tsx` (12 testes) e `tests/stock/open-vials.test.tsx` (5 testes);
  - o relatório do Codex.

## O que foi aprovado

- **"Conferir o dia"** (`stock.count`) abre a conferência na unidade ativa e leva à contagem.
  - Com uma contagem em andamento (`stock.inventory_open`), avisa e abre a que está aberta ou enviada.
  - A lista mostra o tipo, o dia e a situação, com "Conferido sem diferença" em tom de sucesso, e tem filtro pelo tipo.
- **A contagem do dia:**
  - "Lotes do dia" primeiro, com "Conte todos os lotes do dia" e os selos "Movimentou hoje" e "Frasco aberto";
  - os outros lotes ficam recolhidos, num botão com `aria-expanded`;
  - a contagem continua cega: o saldo só escolhe os lotes, e o esperado nunca aparece a quem conta;
  - o erro `stock.daily_check_incomplete` aparece junto da lista, com o `detail` da API. O foco vai para o primeiro lote
    do dia sem contagem, e a lista é recarregada (um lote que movimentou depois da abertura entra).
  - As mensagens de envio são "Conferência fechada: tudo bateu" (`closed`) e "Conferência enviada: há diferença, e quem
    aprova foi avisado" (`submitted`). Nenhuma diz quanto falta.
- **Para quem aprova:**
  - a coluna "Aplicações no dia" só aparece junto do esperado revelado pela API;
  - na diferença negativa, aparecem "Confira as doses aplicadas e não registradas" e os links para as pessoas
    vacinadas com o lote (`/estoque?lote=<id do lote>`, sem dado pessoal na URL) e para a fila de aplicação;
  - o cancelamento da contagem enviada só aparece para quem pode aprovar. Quem contou lê "Só quem aprova pode cancelar
    a contagem enviada". A API também recusa.
- **Frascos abertos** (`#frascos-abertos` na visão do estoque):
  - cada frasco mostra as doses usadas e as que restam, a hora em que vence (no fuso da unidade) e quem abriu;
  - o vencido com sobra mostra "Registrar perda" só para `stock.loss`. O formulário de sempre vem com o lote, as doses
    restantes, o motivo "Frasco aberto vencido" e o `openVialId`;
  - a perda é sempre um clique de uma pessoa (ADR-0038, decisão 11);
  - ao lançar, a tela recarrega os frascos, os saldos e os avisos. A perda acima do limite do dia vira pedido, com o link.
- **Os avisos novos** levam ao lugar certo, também pela central (`alertHref`):
  - `stock_inventory` vai para `/estoque/inventarios/{id}`;
  - `unit` vai para `/estoque/inventarios`;
  - `stock_open_vial` vai para `/estoque#frascos-abertos`.
- **A central:**
  - as nove rotinas vêm do catálogo;
  - cada prazo tem o próprio campo, com os limites do catálogo, o erro por campo e o foco no campo errado;
  - o rótulo do inventário atrasado é "Avisar depois de quantos dias sem inventário completo".
- **A aplicação:** o lote com frasco aberto tem o selo "Frasco aberto · restam N doses até HH:mm" e vem primeiro, na
  ordem da API. Escolher outro lote continua pedindo o motivo.

## Segurança e LGPD

- **Nenhum nome de paciente** nas telas novas. "Pessoas vacinadas com este lote" leva à tela que já existia, com a
  mesma permissão.
- **Nada de dado de saúde em URL, console ou storage.** Os links levam só o id do lote ou do inventário.
- **Nenhuma escrita nova:** as telas usam as rotas da ADR-0038, auditadas, e as permissões continuam sendo conferidas
  pela API (a tela só esconde).

## Acessibilidade

- Os selos são texto, e os grupos têm título (`region` com nome).
- O grupo recolhido tem `aria-expanded`.
- O erro da conferência tem `role="alert"` e recebe o foco quando não há campo pendente.

## Verificação

- **Codex:** lint, typecheck, Prettier e `pnpm --filter @sl/web test` (172 arquivos, 3.053 testes), em
  `.ai/handoffs/T-0065-codex.md`.
- **E2E do Claude** (`e2e/supplies-real.spec.ts`, "conferência do dia", contra a API real):
  - "Conferir o dia" abre a contagem com os lotes do dia, e quem conta não vê o esperado;
  - enviar sem contar mostra "Falta contar N lotes do dia.";
  - contar os lotes do dia com uma dose a menos envia a conferência com diferença;
  - quem contou lê que só quem aprova cancela;
  - o Gerente vê "Aplicações no dia", as pistas e os dois links, aprova, e o saldo cai uma dose;
  - a lista mostra "Conferência do dia · dd/mm/aaaa".
- **E2E com a API fictícia** (`e2e/stock.spec.ts`), nos temas claro e escuro, a 375, 768 e 1440 px:
  - a conferência do dia com o selo "Frasco aberto", o grupo recolhido e o erro da conferência incompleta;
  - a seção "Frascos abertos";
  - o axe (WCAG 2.2 AA) e nenhuma rolagem lateral;
  - capturas a 375 px conferidas pelo Claude.
- **Suítes completas, 04/12/2026, no sl_integ_test:**
  - **com a API fictícia (CI=1):** 287 testes passaram;
  - **de ponta a ponta:** 73 testes passaram na primeira rodada. A central de avisos falhou por uma demora de 5 s na
    resolução de `localhost` (DNS) na primeira chamada da API do teste, e o teste das rotinas passou a esperar até
    20 s. A corrente que não rodou passou depois: 28 testes passaram e 3 foram pulados, como antes;
  - **API:** 1566 testes passaram e 30 foram pulados;
  - **web e contratos:** 3053 e 342 testes passaram, com o lint e o Prettier.
