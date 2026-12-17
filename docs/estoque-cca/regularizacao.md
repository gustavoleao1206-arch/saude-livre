# Cadastro pendente e regularização de estoque

Auditoria da base `fa463cce` de 16/12/2026. O [ADR-0045](../../.ai/decisions/ADR-0045-central-inteligente-do-estoque.md) e o adendo de implantação preservam a aprovação por pedido e por registro de origem. Os caminhos de API abaixo partem de `/api/v1`.

| Função e estado inicial | Acesso anterior e API | Acesso na central | Autorização por unidade | Evidência |
| --- | --- | --- | --- | --- |
| Saldo inicial completo e incompleto, existente | `/estoque/saldo-inicial` e `POST /stock/openings` | Configurações → Saldo inicial | Receber, depois aprovar | API “lança as linhas pendentes”, “as linhas pendentes não fecham”, “recusa vacina inativa”, navegador |
| Consultar origens, existente | `/estoque/cadastro-pendente` e `GET /stock/pending-items` | Estoque → Cadastro pendente ou alerta → Regularizar agora. Filtros `unidade`, `vacina` e `situacao` preservados | Ler | Tela “lista usa vacina”, “filtros de unidade”, “lista exibe esqueleto” |
| Filtrar doses pendentes sem custo, ausente | Lista por situação, sem filtro de custo | Filtro `semCusto=1` | Ler e ver custos | Testes da lista e da API |
| Detalhe e livro-razão, existente | `/estoque/cadastro-pendente/:id` e `GET /stock/pending-items/:id` | Mesma rota por origem, com links para o pedido e o inventário | Ler. Valores só com ver custos | Tela “detalhe mostra razão”, API “completar” |
| Conferir e distribuir em até 20 lotes, parcial | Detalhe e `POST /stock/pending-items/:id/completion` | Assistente de regularização no detalhe, prévia por origem e lote, saldo após aprovação | Receber. Custo documentado só com ver custos | Contrato, tela, mock, API e navegador |
| Aprovar ou recusar, existente | `/estoque/aprovacoes#<id>` e `POST /stock/requests/:id/approve` ou `reject` | Controle → Aprovações, ou Ver aprovação no cadastro | Aprovar. Outra pessoa salvo implantação | API “implantação” e “completar”, navegador com API simulada |
| Atualizar alertas e físico, existente | `GET /stock/center`, `GET /stock/alerts` | Estoque → Indicadores e alertas | Ler. Valores só com ver custos | API “as doses pendentes entram no físico”, mock “no físico e no valor” |
| Acertar contagem por inventário, existente | `/estoque/inventarios/:id` e `PUT /stock/inventories/:id/counts` | Controle → Inventários | Contar, depois aprovar sem ter contado | API “o inventário conta o pendente”, tela “inventário completo”, mock “conta o pendente” |

## Permissões

A referência é a [definição dos papéis do sistema](../../apps/api/src/core/access/system-roles.ts). Os papéis personalizados seguem as permissões efetivas. Ler requer `stock.read`, ver custos requer `stock.costs.read`, receber requer `stock.receive`, contar requer `stock.count`, aprovar requer `stock.adjust`. Nos papéis padrão, administrador e gerente têm essas concessões no respectivo escopo. O aplicador lê, recebe e conta. O financeiro e o auditor têm leitura e consulta de custos. Caixa e recepção não têm acesso de estoque por padrão.

## Regras de preservação e fluxos secundários

- A origem pendente integra o físico e o custo conhecido. Ela fica fora do disponível e das operações de venda, reserva, aplicação, transferência e devolução. Inventário completo pode acertar a contagem. Conferência diária e quarentena de lotes não regularizam a origem.
- `stock_pending_items` e o razão `stock_pending_movements` preservam a origem. A aprovação vincula a saída `completion` à entrada `opening` do lote e ao mesmo pedido, dentro da transação existente. Não há compra, título, nota, RNDS ou integração externa. O motor oficial de custos por lote prioriza a média de recebimentos não estornados, com o saldo inicial aprovado como alternativa.
- Há uma solicitação aberta por origem. O bloqueio transacional por registro é compartilhado com o inventário. O banco impede saldos negativos. A aprovação confere a vacina, a unidade e a quantidade. Recolhimento ativo e vencimento bloqueiam a parcela correspondente. Um bloqueio preexistente não é liberado. O alerta segue ativo enquanto houver doses pendentes e a rotina de integridade compara o saldo com a soma dos movimentos.
- A aprovação própria da implantação vale apenas para saldo inicial e cadastro pendente, por administrador da rede sem outro aprovador ativo na unidade. O sistema confere isso no servidor e registra a exceção na auditoria.
- A regularização opera sobre uma origem por vez, em vários lotes. Origens distintas conservam decisões independentes. O saldo físico já incluía as doses pendentes. Somente o saldo aprovado passa a ser tratado por lote.

## Testes rastreáveis

- [Contratos](../../packages/contracts/src/stock-pending.test.ts)
- [Integração com PostgreSQL sintético](../../apps/api/test/supplies/stock-pending.e2e.test.ts)
- [Interface](../../apps/web/tests/stock/pending-screens.test.tsx)
- [Simulador](../../apps/web/tests/stock/pending-mock.test.ts)
- [Navegador com API fictícia](../../apps/web/e2e/stock-pending.spec.ts)


## Resultado da implementação

O pedido usa `expectedDosesRemaining` e `expectedMovementCount` para conferir a prévia. As duas propriedades são opcionais para compatibilidade. A transação grava a fotografia conferida no pedido novo e compara o saldo e a contagem do razão sob a mesma trava na aprovação. Se houver conflito, nenhuma linha é lançada. O aprovador pode rejeitar o pedido desatualizado para permitir nova distribuição. Pedidos antigos permanecem válidos com as verificações originais.

Um custo documentado novo requer valor por dose, com até quatro casas, e referência do documento. A origem deve estar sem custo e o lote deve ser novo. Essa limitação impede que um custo digitado sobrescreva a apuração já existente de um lote compartilhado pela rede. O pedido guarda a referência em suas linhas. Envio, leitura desse valor e decisão de um pedido com novo custo exigem `stock.costs.read` na unidade, além das permissões normais. A parcela não distribuída mantém o custo original ou a ausência dele. A repetição de uma chave após a mudança de perfil ou unidade também exige as permissões atuais antes de devolver valores e referências.

O atalho à aprovação usa a unidade do registro, inclusive quando diverge da unidade ativa. O fluxo de consulta mantém os filtros permitidos ao voltar. A implantação continua permitindo a exceção registrada no ADR.

### Conferência sintética B

| Momento | Físico de Qdenga | Pendente de Qdenga | Disponível de Qdenga | Físico da unidade | Pendente da unidade |
| --- | ---: | ---: | ---: | ---: | ---: |
| Abertura aprovada | 80 | 80 | 0 | 207 | 207 |
| Pedido de 50 aguardando | 80 | 80 | 0 | 207 | 207 |
| Aprovação das 50 | 80 | 30 | 50 | 207 | 157 |
| Aprovação das outras 30 | 80 | 0 | 80 | 207 | 127 |

O ensaio B usa valores sintéticos próprios, independentes do cenário A. Compara também os identificadores de origem, pedidos e lotes, o razão e as contagens de recebimentos, compras, títulos e documentos fiscais. O físico mensal e o investimento permanecem iguais entre as aprovações. Em casos separados, 81 doses são recusadas, o reenvio da mesma chave devolve o pedido, a confirmação repetida não relança saldo, a contagem concorrente invalida a prévia e o recolhimento alcança apenas o lote afetado.
