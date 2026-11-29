# T-0045 — Parecer da revisão (Claude, 29/11/2026)

**Resultado:** aprovada. A entrega está no commit `7525693`, juntado na `feature/claude-m09-pacotes` em `1ae0025`. Falta o E2E no navegador antes de integrar no `develop`.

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

## Pendente

- **E2E no navegador:** axe com o contraste e a área de toque reais, e a largura em 375, 768 e 1440 px, nos temas claro e escuro. O sandbox do Codex não abre porta, e o teste não rodou aqui.
  - Exige as rotas `/official-records` na API fictícia dos E2E.
  - Exige um spec do painel e uma conferência no navegador.
