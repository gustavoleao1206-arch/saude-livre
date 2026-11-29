# T-0050 — "Alterar" e "Excluir", parte 3: os demais módulos

Você é o especialista de frontend do SAÚDE LIVRE CRM. Leia `AGENTS.md` antes de começar.

**Regras gerais**
- Trabalhe só nos caminhos `allowed` de `.ai/scope/T-0050.json`.
- Sem commits, sem rede e sem dependências novas.
- Tudo em português.
- Acessibilidade WCAG 2.2 AA.
- LGPD: nada de CPF, nome ou dado de saúde em URL, `localStorage` ou `console`.
- As fachadas (`features/*/data.ts` e os outros `*-data.ts`) e os contratos são do Claude: use-os, não os altere.

## Contexto

As partes 1 e 2 já foram aprovadas:
- **T-0034:** o componente único em `components/ds` (`RecordActions` e `DeleteDialog`);
- **T-0049:** o financeiro inteiro.

Leia `.ai/architecture/M06-revisao-financeiro.md` (5.1, o padrão, e 5.2, o mapa por tela) e os relatórios `.ai/handoffs/T-0034-codex.md` e `T-0049-codex.md`.

Esta parte 3 fecha a frente 2. Todas as linhas do mapa 5.2 que faltam ganham o menu "Ações: …" nas listas e os botões no cabeçalho do detalhe. Ficam de fora:
- o fiscal (outra sessão);
- os pacotes (outra sessão);
- o financeiro (já feito).

## O padrão, igual às partes 1 e 2

- **Itens do menu:** "Alterar" e "Excluir".
- **Item que não vale pela situação ou pela permissão:** continua visível, com o motivo em texto.
- **Item que não existe na tela** (no mapa, "—"): não entra.
- **Regra de quando cada ação vale:** é a que as telas já têm. Reaproveite-a para o motivo.
- **Confirmação simples** (confirmar e, quando a API pede, o motivo): use o `DeleteDialog` com o efeito real (`deactivate`, `reverse`, `cancel` ou `delete`).
- **"Excluir" que já tem um formulário próprio** (o cancelamento da venda paga, com a devolução; o pedido de estorno do recebimento; a perda; o encerramento do recolhimento): o item do menu **abre o formulário que já existe**, sem refazê-lo.
- **As outras ações** (aprovar, conferir, receber, registrar chegada, aplicar, reativar, reenviar, imprimir): continuam como estão, com os mesmos rótulos.

## Livros-razão: nunca apagar

No estoque, nas aplicações, no caixa e nas vendas, o "Excluir" é **sempre** a operação de estorno, cancelamento ou pedido que a fachada já tem, **com motivo** quando a API pede. Nunca é uma exclusão. O texto do diálogo diz isso, por exemplo: "Será lançado um estorno com o motivo; o lançamento original fica no histórico."

As aplicações seguem o ADR-0013: a correção é estornar e aplicar de novo, então não há "Alterar".

## O mapa desta parte

O mapa completo está em 5.2. Seguem as linhas desta parte.

| Tela | "Alterar" | "Excluir" |
|---|---|---|
| Unidades e CNPJs | dados cadastrais | inativar (reativar continua) |
| Usuários | dados, papéis e unidades | inativar (reativar continua) |
| Papéis | permissões | apagar o papel criado pela rede **sem usuário**; o do sistema, desabilitado com o motivo |
| Meu perfil | dados | sessões e dispositivos: **encerrar** |
| Pacientes | cadastro e responsáveis | inativar; o vínculo do responsável: encerrar; "unificar duplicado" continua como ação própria |
| Consentimentos | autorizar (o fluxo que existe) | retirar a autorização (fica no histórico) |
| Catálogo de vacinas | cadastro e apresentações | inativar |
| Fornecedores | cadastro | inativar |
| Compras (pedido) | o rascunho | cancelar com motivo (o número fica) |
| Alçadas de compra | limites | — |
| Estoque › Recebimentos | correção de validade | pedir o estorno (outra pessoa aprova) |
| Estoque › Perdas e bloqueios | — | a perda pendente: rejeitar na fila; o bloqueio: liberar |
| Estoque › Inventários | contagem | cancelar |
| Estoque › Recolhimentos | — | encerrar |
| Estoque › Mínimos | mínimo | zerar o mínimo |
| Estoque › Transferências entre unidades (M10, se a tela existir) | — | o que a fachada oferecer de cancelamento ou estorno, com motivo |
| Cadeia de frio | o equipamento; a leitura por correção com motivo | inativar o equipamento |
| Saldo inicial do estoque | — | rejeitar o pedido pendente |
| Vendas (rascunho) | itens e desconto | descartar (`delete`) |
| Vendas (confirmada) | trocar item, vacina ou beneficiário (o fluxo que existe) | sem pagamento: cancelar; com pagamento: o pedido de cancelamento com devolução (o formulário que existe) |
| Aprovações de vendas | — | retirar o próprio pedido |
| Preços e serviços › Serviço | serviço | inativar (o preço foi na parte 1) |
| Caixa | — | despesa, receita extra e sangria a receber: **pedir estorno**; suprimento: **retirar** (os fluxos da T-0033) |
| Empresas | cadastro | inativar |
| Contratos | o rascunho | cancelar (sem venda) ou encerrar |
| Agendamentos | remarcar | cancelar |
| Grade da agenda | horários | apagar a exceção |
| Aplicações | — (ADR-0013) | estornar com motivo |
| Doses de outro local | — | anular com motivo |

**Operação que não existir na fachada:** se alguma linha do mapa pedir algo que a fachada não tem, não invente. Deixe o item fora e anote no relatório.

## Rótulos e os E2E

Os E2E do Claude (`apps/web/e2e/*.spec.ts`) usam os rótulos de hoje. Você pode lê-los, mas não editá-los. Antes de mexer numa tela, procure nos E2E os rótulos dela.
- O que virou item de menu muda de caminho ("Ações: …" → "Alterar"/"Excluir"), e isso é esperado.
- **Mantenha iguais** os rótulos dos campos e das mensagens dos formulários que continuam existindo: motivo, resultado e mensagem de sucesso.

**No relatório**, faça uma tabela de todo botão que saiu da tela e virou item de menu. Ela deve trazer:
- o rótulo antigo;
- o novo caminho (menu e item);
- o novo nome do campo do motivo e do botão final, quando mudaram;
- os arquivos e as linhas dos E2E que usam o rótulo antigo.

O Claude ajusta os E2E por essa tabela.

## Testes (Vitest)

- **Em cada módulo:**
  - o menu com os itens certos;
  - o item desabilitado com o motivo nos casos principais;
  - o diálogo com o efeito e o motivo quando a operação pede;
  - a fachada chamada com os argumentos certos (espione as fachadas).
- Os testes atuais continuam passando. Ajuste-os onde o botão avulso virou item do menu.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

O E2E é do Claude: não rode nem edite `e2e/**`.

**Relatório:** escreva `.ai/handoffs/T-0050-codex.md` com o que fez, a tabela dos rótulos, as decisões, os testes e o que ficou de fora.
