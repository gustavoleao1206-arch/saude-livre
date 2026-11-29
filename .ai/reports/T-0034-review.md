# T-0034 — Revisão do Claude ("Alterar" e "Excluir", parte 1)

**Parecer: aprovada na rodada 2** (29/11/2026). Na `feature/claude-financeiro-gerencial` entraram:
- as telas em `37d6f94` (rodada 1, squash de `ea50b23`) e `9f61794` (rodada 2, `9951f33`), vindas da `feature/codex-T-0034-alterar-excluir`;
- o E2E do Claude em `e73d6b7`.

## O que foi entregue

A parte 1 da decisão 34 (`.ai/architecture/M06-revisao-financeiro.md`, 5.1 e 5.2), sobre a API da C-23 (contratos 0.23.0):

- **Componente único (`components/ds`):**
  - `RecordActions`: o menu "Ações: …" da linha, com "Alterar" e "Excluir", e os botões do detalhe. O item indisponível continua visível, com o motivo em texto ligado por `aria-describedby`.
  - `DeleteDialog`: a confirmação com o efeito real (inativar, estornar, cancelar ou apagar). O motivo pode ser livre (3 a 300 caracteres) ou de lista fechada. Não envia duas vezes e mostra o erro sem fechar.
- **Financeiro › Transferências:** "Excluir" estorna a transferência ou o depósito, com motivo. Fica desabilitado, com o motivo, para quem registrou ou confirmou e para quem não tem `finance.approve`. Mostra o selo "Estornada", quem estornou, quando e o motivo, e o filtro "Estornadas".
- **Vendas › Preços:** no histórico, "Alterar" abre o preço novo com o item e a unidade, e "Excluir" cancela só o agendado. O preço em vigor fica com o motivo "Preço em vigor: para trocá-lo, cadastre um preço novo." O cancelado tem o selo "Cancelado".
- **CRM › Histórico:** "Excluir" anula o registro, com o motivo da lista fechada e o aviso do "não quer mais receber". Vale para o autor em 24 horas ou para quem tem `crm.void`. O anulado tem o selo "Anulado".
- **Auditoria:** os campos legíveis das três ações novas.
- **Mocks:** a regra das três operações, espelhando a API. A ordem dos estornos no razão do mock é a da `finance_post`.

## Rodada 1 (`ea50b23`)

- **Conferido pelo Claude:**
  - escopo verde (21 arquivos);
  - a regra dos mocks contra a API (permissões por conta, situações, autoria, saldo, idempotência do cancelamento e da anulação, o preço cancelado fora da vigência, o anulado fora do resfriamento e a revogação que não volta);
  - LGPD: nada novo em URL, `localStorage` ou `console`.
- **Achados:**
  1. **Axe com o menu aberto:** violação `aria-hidden-focus` em `.group/sidebar-wrapper`, em 375 e 1440 px e nos dois temas. O `DropdownMenu` modal do Radix escondia o resto da página com `aria-hidden` sem torná-lo inerte. Foi para a rodada 2.
  2. **Mock do estorno sem `finance.approve` em lugar nenhum:** respondia `resource.not_found`; a API responde `access.forbidden` pelo guarda. Foi para a rodada 2.
  3. **Fluxo realizado da API, apontado pelo Codex no mock:** o estorno da diferença de chegada de um depósito estornado não entrava no realizado; a perda continuava no fluxo. Era um defeito da C-23 na API. Corrigido pelo Claude em `603dd76`, com o teste.

## Rodada 2 (`9951f33`)

- O menu ficou não modal (`modal={false}`), com o teste de componente de que nada fora dele fica `aria-hidden` com elemento focável.
- O mock começa por `authorize(s, "finance.approve")`.
- Escopo verde.

## Testes executados pelo Claude

- **Web:** lint, tipos e 2.329 testes, todos passando.
- **API:** o teste do estorno da transferência, com o fluxo realizado (`603dd76`), passou 15 de 15 com `settlements.e2e`. Os da baixa e dos relatórios passaram 23 de 23. A suíte inteira da API rodou na C-23: 1.221.
- **E2E novo com mocks no build de produção (`e2e/record-actions.spec.ts`), 7 de 7:**
  - o estorno da transferência por outra pessoa, com motivo, e o selo;
  - o preço em vigor que não se exclui, com o motivo;
  - a anulação do contato pelo autor, com o motivo da lista fechada;
  - axe com o menu e o diálogo abertos e sem rolagem horizontal, em 375 e 1440 px, nos dois temas.
  - Na rodada 1, falharam 5: o axe (achado 1) e o próprio E2E, que clicava no botão desabilitado antes do motivo.
- **Suíte inteira com mocks no build de produção:** 276 de 276, sendo 4 só na repetição.
  - Na primeira rodada, o axe de `commerce.spec.ts:62` (`/vendas/precos`) passou do tempo nas duas tentativas. Sozinho, passou.
  - Os instáveis mudam a cada rodada e são todos o axe sob carga.
- **E2E de ponta a ponta** (API real em produção, banco próprio `sl_fin_e2e_test`): 63 de 63. A primeira tentativa não compilou a API, porque os contratos compilados eram anteriores ao `develop` 0cf75b7.
- **Não executado:** HawkScan (sem `HAWK_API_KEY`).

## Pendências

- **Partes seguintes da frente 2:** as outras linhas do mapa 5.2 (cadastros, estoque, compras, vendas, agenda, pacientes e aplicações), com o componente desta parte. Usar números novos de tarefa.
- **Fluxo realizado do mock (`mocks/commerce/reports.ts`):** ainda conta os estornos de transferência entre contas. Está fora do escopo desta tarefa e vai na próxima parte que tocar o financeiro.
