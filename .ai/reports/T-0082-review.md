# T-0082 — Revisão do Claude

## Rodada 1 (11/12/2026)

**Parecer:** aprovada, com um ajuste de texto feito pelo Claude na integração. Não houve pedido de correção ao Codex.

A base é a `feature/claude-estoque-inteligente`, com a API da etapa 4 (ADR-0045, contratos 0.54.0) e a camada de
dados do web (e4c4f949). A T-0081 correu ao mesmo tempo, em outra worktree.

### O pedido

Etapa 4 do pedido do proprietário (§10, §36, §39 e §43): a central de perdas, a destinação formal dos descartes, os
arquivos, a rastreabilidade do lote, o relatório do recolhimento e a perda por vencimento na sugestão de compra.

### Escopo

O scope guard, com a lista dos arquivos da worktree: os 20 arquivos estão no escopo de `.ai/scope/T-0082.json` (com
o `[id]` escapado, 30292914).

- **Rotas novas:** `estoque/perdas`, `estoque/descartes`, `estoque/lotes/[id]/rastreio` e
  `estoque/recolhimentos/[id]/relatorio`, com `requireSession` e `SessionSync`.
- **Componentes novos:**
  - `features/stock/sanitary/`: `common.tsx`, `losses.tsx`, `disposals.tsx`, `reports.tsx` e `print.css`;
  - `features/stock/attachments/index.tsx`.
- **Telas alteradas:**
  - `shared.tsx`: "Perdas" e "Descartes" no menu;
  - `center/lots.tsx`: "Rastrear" em cada lote;
  - `purchases/suggestions/table.tsx`: a perda por vencimento.
- **Testes:**
  - novos: `sanitary-losses`, `sanitary-disposals`, `sanitary-reports`, `attachments-files` e `expiry-loss`;
  - ajustado: `center-screens`.

### O que foi conferido no diff

**Sem descarte automático (§10)**
- Só o formulário confirmado chama `createDisposal`. Nenhuma mudança de situação cria descarte.
- Cancelar pede `stock.adjust`, o motivo e a confirmação. O texto diz que as perdas voltam a aguardar a destinação.
- O cancelado continua visível.

**Arquivos**
- **Antes do envio:** o tipo e o tamanho são conferidos no cliente; a API confere o conteúdo. A escolha não envia
  sozinha: o envio é pelo botão "Enviar arquivo".
- **Limites:** até 5 por registro. O descarte cancelado não recebe arquivo.
- **Download:** `downloadAttachment` traz o Blob, um `<a download>` temporário baixa o arquivo e a URL do Blob é
  revogada logo depois. Sem aba nova, sem prévia, sem data URL e sem storage.

**Dados pessoais (§39)**
- O rastreio e o recolhimento só mostram as pessoas que a API devolve. O telefone aparece como veio.
- Os avisos de pessoas restritas e de limite de 2.000 vêm dos campos da API.
- As duas páginas dizem que a consulta fica registrada na auditoria.
- No StrictMode, a consulta auditada roda uma vez por montagem, e a impressão reusa a resposta. Uma impressão não
  gera um segundo registro na auditoria.
- Recolhimento: "O aviso aos pacientes é feito pela equipe. O sistema não envia mensagens." Não há botão de envio.

**Central de perdas**
- Os números (taxa, custos, avisos) vêm da API; o front não recalcula.
- O custo só aparece com `financial`. Sem ele, o valor fica nulo e a tela diz o motivo.
- O gráfico vem com a tabela equivalente.

**Impressão**
- O `print.css` esconde o menu e a navegação do estoque e deixa as tabelas inteiras.
- O CSS fica limitado a `.sanitary-report`, sem efeito nas outras páginas.

### Ajuste do Claude na integração

- **Sugestão de compra:** "1 dose vencida (…) em 90 dias" no singular. O texto agora é "N doses vencidas (x %) em 90
  dias", e o teste foi ajustado.

### Verificação

A verificação foi executada na branch integrada, com a T-0081, a T-0082 e os ajustes:

| Verificação | Resultado |
|---|---|
| Lint, typecheck e Prettier | verdes |
| Vitest | 204 arquivos, 3.492 testes |

O Codex não conseguiu abrir a porta do E2E no sandbox (`EPERM`). O E2E rodou na branch integrada (relatório da etapa
4).
