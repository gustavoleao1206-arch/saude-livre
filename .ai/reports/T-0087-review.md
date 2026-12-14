# T-0087 — Revisão do Claude

**Parecer: aprovada, com um ajuste do revisor.** Telas do cadastro pendente no saldo inicial (ADR-0045, contratos
0.57.0), pedido do proprietário de 14/12/2026 ("Criar a pendência").

## O que foi conferido

- **Escopo:** o scope guard sobre os 17 arquivos do Codex (`--files`, porque a branch do Codex parte da
  `feature/claude-estoque-inteligente`, não da `develop`) → todos no escopo da T-0087. O caminho
  `cadastro-pendente/[id]/page.tsx` acusou de início: o `[id]` era lido como classe do glob. O escopo passou a
  `cadastro-pendente/**` (as mesmas duas páginas).
- **Arquivos existentes alterados:** `operations.tsx` (saldo inicial e aprovações), `inventories.tsx` (a contagem do
  pendente), `center/current.tsx`, `center/dashboard.tsx` e `center/common.tsx` (coluna, indicador e marca) e
  `shared.tsx` (só o link "Cadastro pendente" em "Controle"). Nenhum cálculo de saldo foi para a tela.
- **Condições do proprietário, uma a uma:**
  - **Doses bloqueadas:** a lista e o detalhe não têm botão de reservar, aplicar, vender, transferir, ajustar nem
    descartar; a única ação é "Completar o cadastro", que vira pedido para outra pessoa aprovar (o E2E confere que não
    há outro botão).
  - **Nada inventado:** sem lote, "Lote não informado"; sem validade, "Validade não informada"; código antigo ausente,
    "Não informado". Os campos opcionais começam vazios. Ao completar, o formulário só traz o lote e a validade quando o
    registro os tem, para a pessoa confirmar.
  - **Alerta:** "Cadastro pendente" leva à lista da vacina (o destino é do Claude, `center/alert-href.ts`, agora com a
    unidade do alerta).
  - **Completar com aprovação:** só apresentações ativas **da vacina do registro**; a soma não passa das restantes
    (aviso na hora e a regra no esquema); sem apresentação da vacina, o link do catálogo e nenhum formulário; com pedido
    aguardando, o link da aprovação e nenhum formulário; sem `stock.receive` na unidade do registro, o motivo.
  - **Validade vencida:** aviso antes de enviar ("as doses entram bloqueadas como vencidas e vão para o descarte"),
    pelo dia no fuso da unidade.
  - **Inventário:** a seção dos pendentes só no inventário completo, contagem cega (zero permitido, com a explicação), o
    esperado só quando a API revela; a conferência do dia não mostra a seção.
  - **Saldo inicial:** linhas completas e pendentes no mesmo pedido, ou só pendentes; o aviso das doses pendentes da
    unidade (`totalDosesRemaining`) com o link para a lista.
- **Permissões:** `stock.read` nas páginas; `stock.receive` por unidade (com as permissões de rede) para completar;
  `stock.adjust` só pela API (`canDecide`); custo só com `costVisible` ("Custo oculto (sem permissão de custos)" ×
  "Sem custo informado").
- **LGPD:** na URL só IDs e códigos (`unidade`, `vacina`, `situacao`); nada em storage nem no console (o E2E confere que
  a descrição da planilha não fica no `localStorage`/`sessionStorage`).
- **Acessibilidade e responsividade:** `fieldset`/`legend` nas linhas, rótulos e erros ligados, selos com texto,
  tabelas com legenda e `scope` e rolagem no próprio contêiner, cartões abaixo de 768 px. O E2E novo
  (`e2e/stock-pending.spec.ts`) roda o fluxo inteiro em claro e escuro, em 375, 768 e 1440 px, com o axe (WCAG 2.2 AA)
  em cada tela e sem rolagem lateral: 6 de 6. As capturas de 375 px (claro) e 1440 px (escuro) foram conferidas a olho.

## Ajuste do revisor

O inventário mostrava sempre "N cadastros pendentes sem contagem", também com zero e com o plural errado em 1. Agora
aparece só acima de zero, com `count()` (singular e plural), na tela e na confirmação da submissão; o teste de tela foi
ajustado ("1 cadastro pendente sem contagem").

## Verificação

- Codex (na worktree): `lint`, `typecheck`, `test` (212 arquivos, 3.654 testes) e `prettier` verdes; o E2E não rodou
  lá (o sandbox não abre porta).
- Claude, depois do ajuste e do merge: web inteira (212 arquivos, 3.654 testes), lint, typecheck e prettier verdes; o
  E2E com mocks do estoque (`stock`, `supplies`, `record-actions`, `smoke` e o novo `stock-pending`: 137 de 137); o E2E
  de ponta a ponta contra a API real no banco de teste (98 passaram, 4 pulados).
