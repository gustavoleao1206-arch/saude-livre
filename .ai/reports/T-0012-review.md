# Revisão da T-0012 (Claude): telas da Etapa 4a — vendas, caixa, aprovações e configuração financeira

**Parecer: aprovada na rodada 2 (14/11/2026).** Commit `032cdcd`, mesclado no `develop` em `2dfc80d`.

## Rodadas

| Rodada | O que houve |
|---|---|
| 1 | Entrega completa sobre os mocks, sem commits: 46 arquivos, 1.246 testes. O Claude salvou no WIP `39bdc00` e mesclou o `develop` com a API das partes 1 a 4 da C-13 (`692e1ec`). |
| 2 (`T-0012-r2`) | Correções da revisão abaixo e alinhamento do mock à API real: 25 arquivos, 1.282 testes. Aprovada. |

## Conferido pelo Claude (rodada 1)

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard --files`, 46 arquivos) | ✅ todos no escopo de T-0012; fachadas, `lib/**`, contratos e API intactos |
| Lint, tipos, prettier | ✅ (o prettier pegou só `e2e/support/fake-api.ts`, que o Claude editou para incluir o perfil Caixa) |
| Vitest | ✅ 1.246 de 1.246 em 67 arquivos |
| E2E com mocks e axe (fora do sandbox, porta 3212, build de produção) | ⚠️ 199 aprovados e 1 instável (`commerce.spec.ts:150`, aviso passageiro não encontrado em 5 s; passou na repetição) |

## Conferido pelo Claude (rodada 2)

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard --files`, 25 arquivos) | ✅ todos no escopo; fachadas, `lib/**`, contratos e API intactos |
| Lint, tipos, prettier | ✅ |
| Vitest | ✅ 1.282 de 1.282 em 69 arquivos |
| E2E com mocks e axe (fora do sandbox, porta 3212, build de produção) | ✅ 200 de 200, sem instabilidade (o cenário que oscilava agora espera o cabeçalho persistente do pedido) |
| Leitura dirigida | seletor de pessoa só com o item da busca (sem `patients.get`); conflito de versão com a mensagem decidida e só "Rejeitar"; troca de forma recusa autores e quem pediu; chave PIX com `autoComplete="off"` e limpa quando o campo some; nenhum armazenamento no navegador; mocks só pelas fachadas |

Pendências para a C-15a (integração): reedição do desconto com o tipo e o valor originais (contrato) e o aviso antecipado da alçada personalizada (contrato).

## Revisões independentes (só leitura)

### Segurança, LGPD e permissões — "aprovar com correções"

Nenhum achado alto. Conferidos e corretos: CPF e telefone fora do DOM; pessoa nunca na URL; nada em `localStorage`; contagem cega na tela e no mock; permissões por tela e por botão; autoaprovação bloqueada; páginas com `requireSession()`; nenhuma importação de mocks a partir de `features`/`app`; recibo sem CPF e com o aviso fiscal.

| # | Gravidade | Achado | Encaminhamento |
|---|---|---|---|
| S1 | média | `PersonField` abre o cadastro completo (`patients.get`) a cada pessoa escolhida, só para saber se está completo: dados demais e "aberturas" falsas na trilha | r2, decisão 1.4: só o item da busca |
| S2 | média | Quem pediu o cancelamento pode trocar sozinho a forma da devolução | r2, decisão 1.5 (a API já recusa) |
| S3 | baixa | Chave PIX fica no formulário depois que o campo some; máscara gravada em devolução em dinheiro | r2, 3.8 |
| S4 | baixa | Campo da chave PIX sem `autoComplete="off"` | r2, 3.8 |
| S5 | informativo | O mock inteiro (com o esperado do caixa) roda no navegador | Some na C-15a (fachadas na API real) |
| S6 | baixa | Cartão de aprovação de desconto sem os itens | r2, decisão 1.6 (link para a venda) |

### Regras e acessibilidade — "pedir correções"

| # | Gravidade | Achado | Encaminhamento |
|---|---|---|---|
| R1 | alta | Devolução de cartão impossível: o plano recusa pagamento "não confirmado" também no cartão | r2, 2.1 |
| R2 | alta | O mock troca o `saleVersion` do pedido pela versão atual e bloqueia pagamento com pedido pendente: o conflito da API vira laço na tela | r2, decisão 1.1 e 2.2 |
| R3–R13 | média | Unicidade de NSU/E2E, caminhos dos erros, pagador incompleto no rascunho, fechamento forçado, sessão submetida, troca e alçada, reedição do desconto, chave PIX oculta, recibo, conferência pelo Financeiro, cancelamento sem pagamento | r2, seções 1 e 3 |
| R14 | média | Teste "fora da unidade não conta" não prova o que diz | r2, 3.11 |
| baixas | baixa | Datas do cartão sem Carnaval/Corpus Christi, `session_not_open`, `awaitingMyApproval`, revisão da abertura, vigência em ISO, rótulos ambíguos, `aria-current`, componentes do design system, formatação | r2, seção 4 |
| testes | — | Faltam testes de tela de estorno, PIX, fechamento forçado, revisão da abertura e troca da forma | r2, seção 5 |

A reedição do desconto como valor fixo (R9) depende de contrato: fica registrada para a C-15a (devolver o tipo e o valor originais do desconto do item).

### Achados na API (do Claude, fora da T-0012)

O revisor de regras também apontou, na API da C-13:

1. **Sigilo do esperado (S1 do documento):** listagem, detalhe e relatório de sessões não excluíam a sessão do próprio conferente.
2. **Escolha da sessão no pagamento:** sem ordem definida quando o operador tem uma sessão submetida e outra aberta.
3. **Período da lista de vendas** em UTC, e não no fuso da unidade.
4. **Suprimento** aceito em sessão de outro dia.
5. **Oráculo do esperado:** a recusa por saldo insuficiente na sangria e na despesa deixa descobrir o esperado por tentativas.

Os quatro primeiros foram corrigidos no `develop` na parte 5 da C-13; o quinto está registrado como risco residual no documento da etapa (seção 7).
