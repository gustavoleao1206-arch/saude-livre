# T-0092 — Revisão da tela "Notas emitidas e recebidas" (Claude)

**Tarefa:** tela da busca no Ambiente Nacional (ADR-0050, contratos 0.62.0)
**Branch:** `feature/claude-nfse-distribuicao-adn` · **Data:** 18/12/2026
**Decisão:** pronta para integrar. Não publicada.

Desde a ADR-0051 quem constrói também revisa. A conferência foi a releitura do diff contra a ficha, os testes abaixo e a
tela aberta no navegador, com a API e os dados fictícios.

## Arquivos

- Novos: `app/(app)/fiscal/emitidas-e-recebidas/page.tsx`; em `features/fiscal/`, `distribution.tsx` (página e CNPJ),
  `distribution-sync.tsx` (situação, interruptor e "Buscar agora"), `distribution-notes.tsx` (período, totais, filtros e
  lista), `distribution-note.tsx` (detalhe e XML) e `distribution-shared.ts`.
- Alterados: `features/fiscal/shared.tsx` (atalho e permissão de rede) e `features/purchases/shared.tsx` (o `ListState`
  aceita o texto do vazio; o padrão não mudou).
- Testes: `tests/fiscal/distribution.test.tsx` (17) e `e2e/fiscal-distribution.spec.ts` (2); a página entrou no axe de
  `e2e/commerce.spec.ts`.

## Verificação

| Comando | Resultado |
|---|---|
| `pnpm lint` e `pnpm typecheck` (web) | sem erro |
| `pnpm check` (formatação, lint, tipos, testes, OpenAPI, segredos, dependências) | verde: contratos 480, web 3.844, API 1.974 (31 pulados) |
| `pnpm exec vitest run` (web) | 226 arquivos, 3.844 testes, todos passando |
| `playwright test` de `fiscal-distribution` e `commerce` (dev, com mocks) | 15 de 15 |
| E2E completos com mocks, build de produção | 360 passaram e 50 foram pulados por condição do próprio teste (por exemplo, pacotes pede `PACKAGE_WORKSPACE_UNITS=*`) |

## Segurança e LGPD

- Nada da nota vai para URL, `console` ou armazenamento do navegador. O E2E confere que a URL fica sem parâmetros.
- O CPF aparece como a API manda, já mascarado. A descrição da nota de pessoa não aparece; a tela avisa que está no XML.
- A página usa `networkPermissions`. A API é a barreira real e já tem os testes de permissão e de isolamento.

## Achados corrigidos na revisão

1. O interruptor saía deformado: o `FiscalPage` impõe altura mínima a todo botão. A regra agora ignora `role="switch"`, e
   isso também conserta os interruptores da aba da descrição.
2. O aviso "As notas aparecem em instantes" continuava depois da busca terminar. Ficou só "Busca ligada." ou "Busca pedida.".
3. O campo do número estava mais baixo que os outros filtros.
4. O fornecedor fictício usava o mesmo CNPJ da própria rede de demonstração.
5. "Buscar agora" menos de um minuto depois da última busca: a API espera completar o minuto, e a tela parava de acompanhar.
   Agora ela acompanha até a busca pedida começar.

A API desta branch (migração, rotina, leitor de XML, rotas, auditoria, purga e exportação) também foi relida, sem achado novo.

## Diferenças em relação à ficha

- Com o certificado vencido, o interruptor trava só para **ligar**. Desligar continua possível.

## Não verificado

- Nenhuma consulta real ao Ambiente Nacional. A primeira busca confirma os nomes dos campos e mostra se as notas de Maceió
  chegam todas.
