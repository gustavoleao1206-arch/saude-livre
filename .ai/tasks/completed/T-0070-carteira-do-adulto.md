---
id: T-0070
titulo: A carteira de vacinas do adulto, exatamente como o modelo impresso da rede
responsavel: codex
branch: feature/codex-T-0070-carteira-do-adulto
worktree: ../codex-T-0070
base: feature/claude-caderneta-adulto (develop 4d7ab61, contratos 0.45.0)
prompt: .ai/prompts/codex/T-0070-carteira-do-adulto.md
contrato: 0.45.0 (`vaccination-card-adult.ts`: o modelo do cartão, as colunas, o encaixe e o alvo do "Adicionar")
depende_de: []
criada_em: 2026-12-05
---

# T-0070 — A carteira de vacinas do adulto

## Objetivo

Pedido do proprietário (05/12/2026), com o PDF "CADERNETA ADULTO - SAUDE LIVRE": "melhore a caderneta dos pacientes
coloque exatamente esta".
- A aba "Cartão de vacinas" ganha o modelo **Adulto**, igual ao impresso:
  - na frente, a grade de 6 colunas e a capa;
  - no verso, a grade de 9 colunas;
  - cada espaço com Data, Lote, Unid. e Ass.
- A tela abre no modelo do adulto a partir de 18 anos e no infantil abaixo disso. A pessoa pode trocar.
- A impressão segue o modelo escolhido.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0070.json`.

## Critérios de aceite (resumo)

- **O modelo:** escolha "Infantil · Adulto" na aba, com o padrão de `defaultVaccinationCardModel`. Nada em URL nem em
  storage.
- **O cartão do adulto:**
  - a capa com a imagem `/brand/carteira-vacinas-adulto-capa.jpg`, o nome e a data de nascimento;
  - as duas grades com as colunas e os espaços de `ADULT_VACCINATION_CARD_SIDES`, o encaixe de
    `placeOnAdultVaccinationCard` e as células em branco;
  - "Outras vacinas" para o que sobra.
- **O "Adicionar"** pelo espaço vazio, nos dois modelos, pelo `VaccinationCardTarget`.
- **A impressão do adulto:** A4 paisagem, a frente numa folha e o verso na outra, no tamanho do modelo e no centro da
  folha.
- **Testes e acessibilidade:** testes de tela, o axe sem violações e nenhuma rolagem lateral a 375, 768 e 1440 px.

## Histórico

- 05/12/2026: criada pelo Claude. O contrato 0.45.0 e a imagem da capa estão na `feature/claude-caderneta-adulto`.
- 05/12/2026: rodada 1 entregue pelo Codex (commit db77a9a), integrada no 394e851.
- 05/12/2026: aprovada na rodada 1, com o contraste no tema escuro e o texto longo na impressão ajustados pelo Claude
  (15d72a5). O parecer está em `.ai/reports/T-0070-review.md`.
- 05/12/2026: fila de ponta a ponta (`E2E_FULLSTACK=1`, banco `sl_integ_test`) na `develop` com a A1 e a T-0070
  juntas: 89 passaram e 3 foram pulados (9,4 min). Integrada na `develop`.
