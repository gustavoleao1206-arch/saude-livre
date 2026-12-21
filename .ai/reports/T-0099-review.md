# T-0099 — Parecer de revisão

**Tarefa:** tela nova de "Preços e serviços" (ADR-0062, contratos 0.83.0)
**Branch:** `feature/claude-precos-servicos` · **Data:** 21/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** ✅ pronta para integrar na `develop`. Não publicada, desligada por padrão (`PRICES_REDESIGN_UNITS`), sem migração e sem nada
gravado em produção.

## 1. Como foi revisada

Um parecer independente de um agente que não construiu o código e só leu o diff (API, contratos, tela, testes e a tela anterior com a variável
desligada). Depois, releitura do diff inteiro e um teste para cada defeito que a tela ou a resposta mostra.

## 2. Achados e destino

Nenhum grave. O revisor conferiu e achou certos: a permissão e a checagem da unidade (as mesmas de `/sale-prices/current`), a RLS, o vigente igual
ao da venda em todos os casos (unidade acima da rede, futuro, cancelado, item só com agendado), a ausência de consulta por item, nenhum custo e
nenhum dado pessoal na resposta, a troca de unidade, nenhum "R$ 0,00", o clique duplo, o cancelar que não grava, os temporizadores, o teclado e o
foco, as permissões e a tela anterior idêntica com a variável desligada.

| # | Gravidade | Achado | Destino |
|---|---|---|---|
| 1 | Média | Dois erros de tipo no teste de componentes: a CI ficaria vermelha (o Vitest não confere tipos) | Corrigido. O build de produção também os acusou |
| 2 | Baixa | Um agendado igual ao preço de hoje aparecia como "próxima troca" e escondia a troca de verdade que vinha depois | Corrigido na API e no mock: só conta o que muda o valor ou a origem. Dois testes novos |
| 3 | Baixa | Excluir o único preço (agendado) de um item deixava o topo do painel com a troca antiga | Corrigido: o painel fica "Sem preço vigente". Teste novo |
| 4 | Baixa | "Novo preço" com a tabela em falha não fazia nada e abria o formulário sozinho depois de "Tentar novamente" | Corrigido: o botão fica desligado sem a tabela. Teste novo |
| 5 | Baixa | Pacote novo aparecia como "Item escolhido" no resumo e "o item" no anúncio | Corrigido: o formulário conhece os pacotes. Teste novo |
| 6 | Baixa | Voltar à aba depois de um minuto relia a tabela duas vezes | Corrigido |
| 7 | Baixa | A leitura da tabela trazia todo o histórico de preços da unidade e da rede | Corrigido: parte do vigente de hoje e lê só as linhas futuras (ADR-0062, 2.1) |

Na releitura: o teste de unidade da API importava o cliente do banco, o que o lint proíbe (ADR-0004); agora usa um valor simples. E uma rodada
minha do Playwright, aberta em paralelo, apagou a pasta de resultados de outra e derrubou um teste do catálogo (arquivo de rastro sumido). Rodando
sozinho, ele passou, também no build de produção.

## 3. Critérios de aceite

Tudo com dados sintéticos. Os valores do anexo do proprietário não estão em teste, semente nem documento. "Navegador" é o Playwright com a API
fictícia (`e2e/precos.spec.ts`), com axe (WCAG 2.2 AA) em cada tela. "API de verdade" é o mesmo caminho com a API e o PostgreSQL locais, num
banco desta sessão (`e2e/precos-real.spec.ts`).

| Critério | Prova |
|---|---|
| 1300 × 950 com o menu aberto: ao menos 8 itens inteiros na primeira tela; nada de R$, valor, data ou palavra curta quebrados | Navegador, medido (linhas de texto por célula, alturas iguais, ações alinhadas), Chrome e Firefox |
| 1366 × 768, 1024 × 768 e 390 × 844: sem rolagem lateral, sem sobreposição | Navegador, medido, Chrome e Firefox |
| As duas Hepatite A, o valor de 4 dígitos inteiro, o nome comprido sem empurrar as ações | Navegador |
| Busca sem acento, filtros, ordem numérica, volta do histórico com tudo no lugar | Navegador e componentes |
| O preço da linha é o da venda nova | API (a tabela contra `/sale-prices/current`, antes e depois de uma troca entrar) e API de verdade (a tabela inteira, item a item) |
| Cancelar não grava; o imediato atualiza a linha; o futuro não troca antes da hora | Navegador, componentes e API de verdade |
| Clique duplo grava uma vez só | Navegador e API de verdade |
| A troca agendada entra sozinha, sem F5 | Navegador, também no build de produção |
| Troca de unidade: nada da anterior sob o nome da nova, nem com a resposta atrasada | Navegador (com a resposta segurada) e componentes |
| Recepção sem as ações de gestão nem Alçadas | Navegador, componentes e API (permissão e unidade) |
| Serviços e Alçadas com as mesmas operações; atalhos do catálogo e dos pacotes | Navegador; `catalog-workspace`, `packages.spec` e `pacotes-real` com a tela nova ligada |
| Nunca "R$ 0,00" para o que não tem preço | Componentes e navegador |
| Com a variável desligada, nada muda | Componentes e os specs da tela anterior (61 de 61) |

## 4. Verificações executadas

Em 21/12/2026. As partes do `pnpm check --e2e` rodaram separadas, uma pesada por vez, e sem apontar o `scripts/e2e-fullstack.sh` para o `sl_dev`:
o `.env` desta worktree usa `sl_precos_dev` e `sl_precos_test`.

| Verificação | Resultado |
|---|---|
| Contratos: compilação, testes e tipos | 682 de 682 |
| Formatação (Prettier) | sem diferenças |
| Lint (API, site e contratos) e tipos (API e site, com `next typegen`) | sem erros |
| Testes do site (Vitest) | 4.361 de 4.361; depois das correções da revisão, os da tela de novo: 18 de 18 |
| Testes da API (suíte inteira, banco de teste desta sessão), depois das correções | 2.454 passaram e 43 ficaram de fora (dependem da CI); nenhuma falha |
| API: `price-table.test.ts` (regra) e `price-table.e2e.test.ts` (banco de teste) | 8 de 8 e 2 de 2 |
| Navegador, tela nova, Chrome e Firefox (`next dev`) | 10 de 10 em cada; de novo depois da revisão: 10 de 10 |
| Navegador, tela nova, build de produção (`next build` + `next start`), Chrome e Firefox | 20 de 20 |
| Lista do job `balcao` da CI, com todas as variáveis ligadas | 70 de 70 |
| Telas que usam preços, com a tela nova ligada (`catalog-workspace`, `commerce`, `stock`) | 139 de 140; o que falhou (leitura de temperatura do estoque, 768 px) passou 12 de 12 sozinho |
| API de verdade (`fullstack-desk`, `-packages`, `-catalog`, `-stock-redesign`, `-prices`) | 23 de 24 na primeira rodada (o do catálogo caiu pela pasta apagada, acima); `fullstack-catalog` e `fullstack-prices` no build de produção: 2 de 2; depois da revisão, `fullstack-prices` e `-packages`: 2 de 2 |
| Tela anterior, com a variável desligada (`record-actions`, `commerce`, `packages.spec`, `catalog-workspace`) | 61 de 61 |
| Segredos (gitleaks) e dependências | gitleaks no commit; nenhuma dependência nova |

## 5. O que não foi validado

- **Com os preços reais da Serraria e da Ponta Verde.** Só dados sintéticos, como manda o pedido. Depois de ligar, conferir a primeira tela a
  1300 px com o menu aberto (roteiro em `docs/precos-servicos/TELA-NOVA.md`).
- **Num celular de verdade.** Só no Playwright a 390 × 844, com toque emulado.
- **A CI do GitHub.** O `pnpm push` só a dispara em PR ou na `develop`. A CI ganhou a tela nova no job `balcao` (Chrome, Firefox e a API de
  verdade); o job E2E continua com a tela anterior.
- **HawkScan**, por falta de chave neste computador.

## 6. Perguntas ao proprietário

No ADR-0062, seção 3, com o padrão conservador já adotado: à vista e parcelado (um preço só), custo e margem fora da tela, itens sem preço
fora da lista, origem padrão "Só nesta unidade" e quais unidades ligam primeiro.
