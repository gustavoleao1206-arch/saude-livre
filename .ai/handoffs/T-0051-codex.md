# T-0051 — Alterar e Excluir, parte 3

## Entrega

Aplicado o padrão de `RecordActions`/`DeleteDialog` aos módulos desta tarefa: menus por registro nas listas e botões no detalhe, quando há tela de detalhe. Itens impedidos por situação, autoria ou permissão permanecem visíveis com o motivo associado. Ações inexistentes no mapa não foram acrescentadas.

- **Administração:** unidades/CNPJs, usuários e papéis. Inativação preserva a reativação; exclusão de papel exige papel da rede sem membros. Dados, papéis e vínculos de unidade do usuário continuam nos formulários existentes.
- **Meu perfil:** Excluir encerra uma sessão ou revoga um dispositivo confiável. As operações em lote continuam com os rótulos anteriores. Alteração cadastral não foi criada: não há operação correspondente na fachada do perfil.
- **Pacientes:** menus nos resultados e últimos cadastros; ações no detalhe e nos vínculos de responsáveis. Inativação conserva o formulário de motivo, óbito e duplicidade; unificação continua no fluxo próprio. Consentimentos usam Alterar para autorizar e Excluir para retirar canais no formulário existente, preservando o histórico e a autoria da autorização.
- **Catálogo e fornecedores:** cadastro/apresentações e inativação, com reativação preservada. Fornecedores também recebem ações na lista.
- **Compras:** rascunho editável; cancelamento com motivo e versão, na lista e no detalhe. Situação/`allowedActions` e permissão orientam os bloqueios. Alçadas recebem Alterar para focar o editor existente, sem Excluir.
- **Estoque:** recebimentos oferecem correção de validade e pedido de estorno; perdas pendentes e saldo inicial permitem rejeição na fila; bloqueios abrem a liberação existente; inventários permitem editar contagem e cancelar; recolhimentos abrem seu encerramento; mínimos permitem editar ou zerar apenas a vacina escolhida. Os outros pedidos da fila mantêm Aprovar/Rejeitar.
- **Transferências M10:** lista e detalhe oferecem Excluir segundo `can.cancel`, com motivo/versão. Pedido é cancelado; envio em trânsito é estornado conforme a operação já oferecida pela fachada. Registrar chegada, conferir e demais ações permanecem.
- **Cadeia de frio:** equipamentos na lista e no detalhe permitem alterar/inativar; leituras permitem corrigir com motivo pelo formulário existente. Leitura já corrigida fica bloqueada com explicação. Reativar e confirmar excursão permanecem.
- **Vendas:** lista e detalhe oferecem edição do rascunho/troca existente e descarte/cancelamento/pedido conforme a situação. Venda paga ou faturada usa o formulário existente de cancelamento; troca de beneficiário continua por dose, agora em Alterar. Retirada do próprio pedido aparece como Excluir no detalhe e nas aprovações. Serviços recebem Alterar/Excluir para editar/inativar; preços não foram modificados.
- **Caixa:** despesa, receita extra e sangria pendente de recebimento pedem estorno com motivo e aprovação de outra pessoa. Suprimento pendente é retirado. Retirar um pedido de estorno já enviado continua como ação própria.
- **Empresas/contratos:** lista e detalhe permitem cadastro/inativação de empresa; contrato permite editar rascunho e cancelar sem vendas ou encerrar quando já há vendas. As doses vendidas continuam válidas.
- **Agenda:** remarcar/cancelar nos registros e no detalhe. Grade permite focar o editor; exceções têm exclusão confirmada.
- **Aplicações/doses externas:** somente Excluir, sem Alterar, conforme ADR-0013. Aplicação abre o estorno existente com motivo e eventual perda; dose externa é anulada com motivo, conservando o histórico.

## Decisões técnicas

1. Consultados `AGENTS.md`, `apps/web/AGENTS.md`, as duas políticas de escopo, M06 5.1/5.2, os handoffs T-0034/T-0049 e a documentação local do Next.js sobre componentes cliente antes da implementação. Contratos e fachadas foram somente lidos.
2. `components/ds/record-controls.tsx` compõe os componentes únicos existentes, sem duplicar menu ou confirmação. Aceita tanto uma confirmação simples quanto a abertura de um formulário existente. `DeferredRecordControls` busca detalhes somente ao abrir o menu quando a lista não contém versão, vínculos ou dados necessários à operação; erro mantém os itens bloqueados e orienta reabrir para tentar novamente. Vendas aplica o mesmo carregamento sob demanda.
3. `DeleteDialog` ganhou somente um rótulo opcional para motivos por opções. O padrão anterior, “Motivo da anulação”, foi mantido para os consumidores existentes. Agendamentos preservam “Motivo” e os valores fechados do contrato, apresentados como opções de rádio.
4. Confirmações simples usam `deactivate`, `reverse`, `cancel` ou `delete` e a operação real da fachada. No estoque, aplicações, caixa e vendas confirmadas não há exclusão física. Os textos esclarecem estorno/cancelamento, motivo, histórico e segunda aprovação quando aplicável. Descarte de rascunho de venda e exclusão de papel/exceção usam `delete`.
5. Formulários com dados adicionais foram reaproveitados: devolução/cancelamento de venda, estorno de recebimento, registro de perda, liberação parcial do bloqueio, encerramento de recolhimento, inativação do paciente com óbito/duplicidade, retirada de canais e estorno de aplicação com eventual produto descartado. Não se reduziu nenhum desses fluxos a um campo livre. Rótulos dos seus campos, botões finais e mensagens foram preservados.
6. Alterar em alçadas, grade, mínimo e contagem leva ao campo/formulário já existente. Zerar um mínimo consulta os valores atuais e envia a atualização completa exigida pela fachada, preservando os demais mínimos.
7. A consulta de permissões dos papéis foi movida para dentro do editor. Antes, sua conclusão podia remontar a célula da tabela e fechar o menu enquanto o usuário o utilizava; o teste de interação reproduziu essa situação.
8. Mantidos os componentes e estilos existentes, foco visível, descrição acessível dos impedimentos, itens bloqueados alcançáveis pelo teclado e comportamento de foco/erro da confirmação compartilhada. O servidor continua responsável por autorização e concorrência.
9. Sem rede, commits, novas dependências ou dados reais. Nenhum novo dado pessoal em URL, `localStorage` ou console. Não houve alteração de fachadas, contratos, API, autenticação, CSP ou configuração.

## Migração dos rótulos para os E2E do Claude

Todos os caminhos abaixo são nomes acessíveis. `Ações: … → Excluir/Alterar` significa abrir o botão do registro e selecionar o `menuitem`. No detalhe, Alterar e Excluir são botões diretos; isso também está indicado. `{…}` representa o conteúdo dinâmico, não texto literal. “Sem ocorrência direta” significa que não foi encontrado seletor do antigo botão nos E2E consultados. Arquivos desta coluna são relativos a `apps/web/e2e/`; suas linhas não foram alteradas.

Nas confirmações simples, o botão final é **Confirmar exclusão**, a saída é **Voltar** e não existe o checkbox do antigo formulário de confirmação. Não reutilizar automaticamente os helpers que exigem aquele checkbox ou o título antigo. Formulários próprios mantêm seus controles. Asserções antigas de ausência de um botão por situação precisam verificar o item visível com `aria-disabled="true"` e seu motivo.

| Tela / rótulo antigo | Novo caminho | Motivo e botão final | E2E que usa o rótulo antigo |
| --- | --- | --- | --- |
| Unidades/CNPJs: Editar | Ações: {nome/razão social} → Alterar | Editor mantido | `organization-receita.spec.ts:33` |
| Unidades/CNPJs: Desativar | Ações: {nome/razão social} → Excluir | Sem motivo; Confirmar exclusão | Sem ocorrência direta |
| Usuários: Desativar usuário | Detalhe: Excluir; lista: Ações: {nome} → Excluir | Sem motivo; Confirmar → Confirmar exclusão | `admin-real.spec.ts:401`; helper antigo em `admin-real.spec.ts:166` |
| Papéis: Editar / Excluir | Ações: {papel} → Alterar / Excluir | Exclusão sem motivo; Confirmar exclusão | Sem ocorrência direta |
| Perfil: Encerrar sessão: {navegador} | Ações: Sessão: {navegador} → Excluir | Sem motivo; Confirmar → Confirmar exclusão | Sem ocorrência direta da ação individual |
| Perfil: Remover dispositivo: {navegador} | Ações: Dispositivo: {navegador} → Excluir | Sem motivo; Confirmar → Confirmar exclusão | `fluxo-real.spec.ts:351` |
| Paciente: Editar (link) | Detalhe: Alterar; lista: Ações: {nome de exibição} → Alterar | Cadastro mantido | `patients.spec.ts:61` |
| Paciente: Inativar | Detalhe: Excluir; lista: Ações: {nome de exibição} → Excluir | Formulário mantido: Motivo, Motivo detalhado, Data do óbito quando aplicável; Confirmar inativação | Sem ocorrência direta |
| Responsável: Alterar vínculo / Encerrar vínculo de {nome} | Ações: Vínculo de {nome} → Alterar / Excluir | Alteração mantida; encerramento: Motivo do encerramento → Motivo; Confirmar → Confirmar exclusão | Sem ocorrência direta |
| Consentimento: Autorizar — {finalidade} | Ações: {finalidade} → Alterar | Formulário Autorizar mantido | `patients-consents.spec.ts:11,63`; `patients-real.spec.ts:180` |
| Consentimento: Retirar canais — {finalidade} | Ações: {finalidade} → Excluir | Formulário Retirar canais mantido | `patients-consents.spec.ts:19,25,55`; `patients-real.spec.ts:202` |
| Catálogo, vacina/apresentação: Editar {nome} / Desativar {nome} | Ações: {nome/nome comercial} → Alterar / Excluir | Editor mantido; inativação sem motivo, Confirmar → Confirmar exclusão | Sem ocorrência direta |
| Fornecedor: Editar fornecedor / Desativar {razão social} | Detalhe: Alterar / Excluir; lista: Ações: {razão social} → Alterar / Excluir | Editor mantido; inativação sem motivo, Confirmar → Confirmar exclusão | Sem ocorrência direta |
| Compra: Editar rascunho / Cancelar pedido | Detalhe: Alterar / Excluir; lista: Ações: {pedido} → Alterar / Excluir | Motivo mantido; Confirmar → Confirmar exclusão | Sem ocorrência direta do botão; `supplies.spec.ts:37` usa o título Editar rascunho, preservado |
| Recebimento: Pedir estorno | Detalhe: Excluir; lista: Ações: Nota {número} → Excluir | Formulário mantido: Motivo do estorno, Confirmar e checkbox | Sem ocorrência direta |
| Lote: Pedir correção de validade | Ações: Lote {número} → Alterar; recebimento também tem Alterar e seleção de lote | Formulário de correção mantido | Sem ocorrência direta |
| Lote: Registrar perda — lote {número} | Ações: Lote {número} → Excluir | Formulário da perda mantido | `stock.spec.ts:73`; `supplies-real.spec.ts:366` |
| Bloqueio: Liberar | Ações: Lote {número} → Excluir | Doses, Motivo da liberação e Confirmar mantidos | `stock.spec.ts:100` |
| Fila, perda/saldo inicial: Rejeitar pedido {id} — {unidade} | Ações: {tipo do pedido} · {unidade} → Excluir | Motivo da rejeição → Motivo; Confirmar → Confirmar exclusão | Sem ocorrência direta |
| Inventário: Cancelar inventário | Detalhe: Excluir; lista: Ações: Inventário {unidade} → Excluir | Motivo do cancelamento → Motivo; Confirmar → Confirmar exclusão | Sem ocorrência direta |
| Recolhimento: Encerrar | Ações: Recolhimento {lote} → Excluir | Motivo do encerramento e Confirmar mantidos | `supplies-real.spec.ts:442` |
| Equipamento: Editar equipamento / Desativar | Ações: {equipamento} → Alterar / Excluir; detalhe: Alterar / Excluir | Editor mantido; inativação sem motivo, Confirmar → Confirmar exclusão | Sem ocorrência direta |
| Leitura: Corrigir leitura | Ações: Leitura {data/hora} → Alterar | Motivo da correção e Confirmar mantidos | `stock.spec.ts:167` |
| Transferência M10: Desistir do pedido / Cancelar envio | Detalhe: Excluir; lista: Ações: Transferência {número} → Excluir | Motivo mantido; final Desistir do pedido/Cancelar envio → Confirmar exclusão | Sem ocorrência direta |
| Venda rascunho: Editar rascunho / Descartar rascunho | Detalhe: Alterar / Excluir; lista: Ações: Rascunho → Alterar / Excluir | Descarte sem motivo; Confirmar operação → Confirmar exclusão | Sem ocorrência direta |
| Venda: Trocar item ou vacina | Detalhe: Alterar; lista: Ações: Venda {número} → Alterar | Formulário de troca mantido | `commerce-real.spec.ts:464` |
| Venda, dose: Trocar beneficiário de {vacina}, dose {índice} | Ações: {vacina}, dose {índice} → Alterar | Formulário de beneficiário mantido | Sem ocorrência direta |
| Venda: Cancelar sem pagamento | Detalhe: Excluir; lista: Ações: Venda {número} → Excluir | Motivo do cancelamento → Motivo; Confirmar operação → Confirmar exclusão | `commerce.spec.ts:291` |
| Venda: Pedir cancelamento com devolução | Detalhe: Excluir; lista: Ações: Venda {número} → Excluir | Motivo do cancelamento, devoluções e Enviar pedido de cancelamento mantidos | `commerce.spec.ts:134,194,196`; `commerce-real.spec.ts:525` |
| Venda faturada: Pedir cancelamento da fatura | Detalhe: Excluir; lista: Ações: Venda {número} → Excluir | Formulário existente mantido | Sem ocorrência direta |
| Pedido no detalhe da venda: Retirar pedido | Ações: {tipo do pedido} da venda → Excluir | Sem motivo; Confirmar retirada → Confirmar exclusão | Sem ocorrência direta |
| Aprovações de venda: Retirar meu pedido | Ações: {tipo do pedido} · {venda/rascunho} → Excluir | Sem motivo; Confirmar decisão → Confirmar exclusão | Sem ocorrência direta |
| Serviço: Editar {nome} / Desativar {nome} | Ações: {serviço} → Alterar / Excluir | Editor mantido; inativação sem motivo, Confirmar → Confirmar exclusão | Sem ocorrência direta |
| Caixa: Pedir estorno | Ações: {tipo} · {descrição} → Excluir | Motivo do estorno → Motivo; Confirmar pedido → Confirmar exclusão | `finance-front-one.spec.ts:62,88,174`; campos/finais em `:64,65,175,176` |
| Caixa, suprimento: Retirar pedido | Ações: Suprimento · {descrição} → Excluir | Sem motivo; Confirmar pedido → Confirmar exclusão | Sem ocorrência direta de retirada de suprimento |
| Empresa: Editar empresa / Desativar empresa | Detalhe: Alterar / Excluir; lista: Ações: {razão social} → Alterar / Excluir | Editor mantido; inativação sem motivo, Confirmar → Confirmar exclusão | Sem ocorrência direta |
| Contrato: Editar rascunho / Cancelar contrato / Encerrar contrato | Detalhe: Alterar / Excluir; lista: Ações: Contrato nº {número} → Alterar / Excluir | Motivo mantido; Confirmar → Confirmar exclusão | Encerrar contrato: `commerce-4b.spec.ts:85`; `finance-real.spec.ts:289` |
| Agendamento: Remarcar / Cancelar | Lista: Ações: {data} às {hora} · {paciente} → Alterar / Excluir; detalhe: Alterar / Excluir | Remarcação mantida; cancelamento: Motivo, agora opções de rádio; Confirmar → Confirmar exclusão | Sem ocorrência direta |
| Grade: Remover exceção de {data} | Ações: Exceção de {data} → Excluir | Sem motivo; confirmação nova: Confirmar exclusão | `appointments.spec.ts:103` |
| Aplicação: Estornar {vacina} | Ações: {vacina} · {data/hora} → Excluir | Motivo do estorno, eventual Motivo da perda e Confirmar estorno mantidos | `applications-real.spec.ts:292` |
| Dose de outro local: Anular {vacina} | Ações: {vacina} · {data} → Excluir | Motivo da anulação → Motivo; Confirmar anulação → Confirmar exclusão | Sem ocorrência direta |

**Controles acrescentados sem retirar botão antigo:** Alterar no cabeçalho do usuário; Alterar nas alçadas de compra e grade; Alterar/Excluir em cada mínimo; Alterar para ir à contagem do inventário; Alterar no recebimento para selecionar o lote; menus das listas que antes só tinham link para detalhe. Os títulos de edição, inclusive “Editar cadastro”, continuam iguais.

**Rótulos semelhantes que continuam:** `finance-front-one.spec.ts:67` refere-se a Retirar pedido de estorno já enviado, preservado; `fluxo-real.spec.ts:332` usa Encerrar todas as outras, preservado; `supplies.spec.ts:141` usa Rejeitar de compra, preservado. Descartar doses bloqueadas continua separado de liberar um bloqueio. O botão Pedir cancelamento com devolução dentro do aviso do formulário de troca também permanece. Reativar, aprovar, conferir, registrar chegada, aplicar, reenviar e imprimir não foram renomeados.

## Testes e verificação

- Acrescentados testes em `tests/admin/record-actions.test.tsx`, `tests/supplies/record-actions.test.tsx`, `tests/stock/record-actions.test.tsx`, `tests/commerce/module-record-actions.test.tsx` e `tests/components/record-controls.test.tsx`. Cobrem menus e detalhe, bloqueios relevantes, texto de efeito, motivo obrigatório, argumentos/versões e fachadas espionadas, preservação dos demais mínimos, formulário de devolução, erro de confirmação e carregamento/repetição após erro.
- Ajustados os testes existentes dos módulos para abrir os menus, conferir itens bloqueados em vez de ausentes e usar os novos rótulos das confirmações simples. Incluídas asserções de chamadas das fachadas em agenda, vínculos de responsáveis e aplicações. O perfil mantém cobertura das operações individuais e em lote. Os testes existentes de acessibilidade/foco também integram a suíte executada.
- `pnpm --filter @sl/web lint`: aprovado, sem erros ou avisos.
- `pnpm --filter @sl/web typecheck`: aprovado, geração de tipos e TypeScript sem erros.
- `pnpm --filter @sl/web test`: aprovado, **134 arquivos / 2.537 testes** (36 casos a mais que os 2.501 da entrega anterior). A última execução inclui a preservação da mensagem do pedido de cancelamento com devolução.
- `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`: aprovado.
- `git diff --check`: aprovado.
- Conferência dos arquivos modificados/novos contra `allowed` e `forbidden` de T-0051 e da política geral: aprovada, incluindo este relatório.
- A suíte emite os avisos de resolução nativa de caminhos do Vite e de `HTMLCanvasElement.getContext` não implementado no ambiente de teste. Não impedem a aprovação; não foram instaladas dependências nem alteradas configurações.

## Fora do escopo / solicitações ao Claude

- **Meu perfil, dados cadastrais:** falta operação de atualização na fachada do perfil; Alterar cadastral ficou fora conforme a regra da tarefa. Não foi reutilizada a administração de usuários para inventar esse contrato. As sessões/dispositivos estão concluídos.
- E2E não executado nem editado, conforme instrução explícita desta tarefa. Cabe ao Claude ajustar os seletores e helpers usando a tabela, inclusive as verificações antigas de ausência dos botões.
- Sem inspeção visual em navegador ou nova auditoria visual de contraste/responsividade. A validação feita foi de código, tipos, formatação, componentes e fluxos automatizados com os estilos existentes.
- Fiscal, pacotes e financeiro não foram alterados; em Preços e serviços, somente as ações de serviços foram modificadas. Nenhuma solicitação de dependência ou mudança fora do escopo. Alterações deixadas na worktree para revisão e commit do Claude.
