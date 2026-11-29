# T-0045 — Parecer da revisão (Claude, 29/11/2026)

**Resultado:** aprovada. A entrega está no commit `7525693`, juntado na `feature/claude-m09-pacotes` em `1ae0025`, e o E2E de ponta a ponta passou em 29/11.

## O que foi conferido

- **Escopo:** o `scope-guard`, com a base `feature/claude-m09-pacotes`, confirma que todos os arquivos estão no escopo de `.ai/scope/T-0045.json`. Nenhuma fachada, contrato, configuração ou dependência foi alterada.
- **LGPD:**
  - nada de armazenamento local, console ou dado na URL;
  - os filtros ficam no estado da tela;
  - o link da ficha leva só o id da pessoa;
  - o CNS do vacinador nunca volta inteiro: depois de salvo, só a dica;
  - o envio do CNS segue a regra: ausente mantém, troca envia o número, remover envia `null`.
- **Regras:**
  - o reprocessar só seleciona os envios com erro, até 100, com confirmação e sem envio duplo;
  - a situação usa `officialRecordLabel`, que nunca diz "Envio confirmado" para a simulação;
  - o selo de atraso vem do `late` da API;
  - o catálogo só oferece imunobiológicos ativos e os fabricantes da tabela.
- **Testes:**
  - web: 2.302 de 2.302, com os 22 testes novos de componente e axe;
  - `typecheck` (com o `next typegen`) e `eslint` limpos;
  - Prettier limpo nos arquivos alterados.
- **Ajuste do Claude:** o menu esperado do perfil aplicador em `src/mocks/mocks.test.ts` ganhou a entrada "application-sends".

## E2E de ponta a ponta (29/11)

- **Como rodou:** build de produção (`CI=1`), com a API real, no banco próprio `sl_m09_test`, nas portas 3291 (web) e 3391 (API), sem nova tentativa.
- **Resultado:** 57 de 57.
- **O teste novo do painel** (`e2e/applications-real.spec.ts`):
  - abre `/aplicacoes/envios` depois da aplicação e do estorno do fluxo;
  - confere a pessoa na lista: em tabela nas telas largas e em cartões nas estreitas;
  - roda o axe (WCAG 2.2 AA) e confere que não há rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro.
- **Na primeira rodada:** só o seletor falhou, por pegar a ocorrência escondida da tabela em 375 px. A tela estava certa.
