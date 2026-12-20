# T-0097 — Diagnóstico do catálogo e matriz de equivalência

Data: 20/12/2026 · Base: `develop@a15b91c8` · Pedido: `Prompt_Catalogo_Vacinas_CCA_Saude.txt` (11 seções, T01 a T11).
Situação do documento: diagnóstico feito **antes** da primeira alteração. A coluna "Teste" foi conferida no fim da entrega (veja
`T-0097-testes.md`).

## 1. Como o catálogo é hoje

| Camada | Onde | O que faz |
|---|---|---|
| Tela | `apps/web/src/app/(app)/catalogo/page.tsx` e `apps/web/src/features/catalog/` | Uma página com três abas: `/catalogo`, `?aba=apresentacoes` e `?aba=insumos` |
| Fachada | `features/catalog/data.ts` | Só fala com a API. Cada criação leva uma `Idempotency-Key`; cada alteração leva a `version` lida |
| API | `apps/api/src/modules/catalog/` | `/vaccines`, `/vaccine-products` e `/consumables`. Ler pede `stock.read` na unidade; gerir pede `stock.catalog.manage` de rede, com MFA |
| Banco | `vaccines`, `vaccine_products`, `consumables` | Cadastros **da rede**. RLS forçada por `tenant_id`. Sem exclusão: só desativar |

**O que é da rede e o que é da unidade**

- Da rede: vacina, apresentação, insumo, código do SI-PNI, linha do cartão, preço "da rede", pacote.
- Da unidade: saldo, lote, reserva, bloqueio, mínimo, preço "da unidade", contrato com empresa (a unidade responsável), envio à RNDS.
- Do CNPJ: o custo médio (ADR-0053).

**O preço é da vacina, não da apresentação.** `sale_prices`, `company_contract_prices`, `vaccine_package_items`, `sale_items` e
`appointment_items` guardam `vaccine_id`. A apresentação só aparece no lote, quando a dose é reservada ou aplicada. A tela nova precisa dizer
isso: mostrar o preço ao lado de uma apresentação não pode dar a entender que cada marca tem um preço.

## 2. Por que aparecem "0 apresentações ativas"

| Hipótese | Conferência | Resultado |
|---|---|---|
| Erro na consulta | `CatalogService` conta `vaccine_products` da vacina com `status = 'active'`, na mesma transação e com a mesma RLS da lista | **Descartada.** A conta está certa. O teste de regressão `catalog-product-count.e2e.test.ts` cobre os quatro casos |
| Falta de acesso | A contagem roda com a permissão da própria lista. Quem não tem acesso recebe 403, nunca zero | **Descartada** |
| Vínculo desativado | Uma vacina com todas as apresentações desativadas também mostraria zero | Possível em tese. A tela antiga **não distingue** os dois casos: este é o defeito real da tela |
| Cadastro que não existe | A carga `catalog-import-vaccines` criou só as vacinas da SBIm. A própria ajuda dela avisa que as apresentações ficam para o cadastro nas telas. O saldo inicial da Ponta Verde entrou como **cadastro pendente**, que existe justamente para dose sem apresentação | **É a causa.** As apresentações não foram cadastradas |

Conclusão: o número está certo e o que falta é cadastro. A tela nova separa "nenhuma apresentação cadastrada" de "todas desativadas" e de
"não foi possível consultar". Nenhum vínculo foi criado por suposição.

Sobre as cinco vacinas sem SI-PNI: `apps/api/src/scripts/catalog/sbim-2026.ts` registra o motivo. Hepatite A, hepatites A e B, VSR e
nirsevimabe têm código **por apresentação**. A raiva tem dois códigos possíveis e espera decisão. Por isso a pendência só se resolve quando
a apresentação for cadastrada; a tela nova explica cada caso.

## 3. Matriz de equivalência

Gestor = `stock.catalog.manage` de rede. Leitor = `stock.read` na unidade.

| # | Função atual | Onde está | Quem usa | Como fica | Teste |
|---|---|---|---|---|---|
| 1 | Abrir pelo menu "Catálogo de vacinas" | Suprimentos e estoque → `/catalogo` | Leitor | Mesmo lugar e endereço. Quem vende também passa a ver, só o modo Atendimento | `auth/navigation.test`, `workspace.test` |
| 2 | Abas Vacinas, Apresentações e Insumos | `?aba=` | Leitor | "Vacinas e apresentações" (Por vacina / Todas as apresentações) e "Insumos". Os endereços antigos continuam | `workspace.test`, `catalog-workspace.spec` |
| 3 | Buscar vacina por nome ou sigla | Campo acima da lista | Leitor | Busca única, em todo o conjunto, com sigla, nome popular, marca, fabricante e códigos | `catalog-search.test`, `catalog-workspace.e2e` |
| 4 | Buscar apresentação por nome, fabricante, GTIN ou ANVISA | Aba Apresentações | Leitor | Mesma busca, na visão Todas as apresentações | `catalog-search.test`, `catalog-workspace.e2e` |
| 5 | Situação: Ativas, Desativadas, Todas | Filtro | Leitor | Filtro rápido Situação, em Gestão | `catalog-workspace.e2e`, `workspace.test` |
| 6 | Filtrar apresentações por vacina | Filtro Vacina | Leitor | A ficha da vacina mostra só as dela; na visão geral, a busca pelo nome da vacina | `workspace.test` |
| 7 | "Carregar mais" | Fim da lista | Leitor | Continua, sem repetir nem pular item | `catalog-workspace.e2e` |
| 8 | Nome, sigla, via e nº de apresentações ativas | Linha | Leitor | Colunas da lista e dos cartões | `workspace.test` |
| 9 | Situação Ativo ou Desativado | Etiqueta em toda linha | Leitor | Só aparece quando o filtro não responde sozinho; sempre na ficha | `workspace.test` |
| 10 | Linha no cartão de vacinas | Texto na linha | Leitor | Ficha → Integrações | `detail.test` |
| 11 | "Também conta para" | Texto em toda linha | Leitor | Ficha → Integrações; na lista, só quando há linha adicional | `workspace.test`, `detail.test` |
| 12 | Código do SI-PNI da vacina | Texto na linha | Leitor | Coluna SI-PNI (situação) e ficha → Integrações (código e nome) | `detail.test` |
| 13 | Código herdado da vacina na apresentação | "(da vacina)" | Leitor | Ficha → Integrações, por apresentação | `detail.test` |
| 14 | Fabricante na RNDS e "O envio aguarda os códigos" | Texto na linha | Leitor | Ficha → Integrações e indicador Pendências de integração | `catalog-workspace.e2e`, `detail.test` |
| 15 | Nova vacina | Botão | Gestor | Botão principal, com campos agrupados e aviso de cadastro parecido | `forms.test`, `catalog-workspace.spec` |
| 16 | Editar vacina | Menu Ações | Gestor | Ficha e menu da linha. Só envia o que mudou | `forms.test`, `catalog-integrity.e2e` |
| 17 | Desativar vacina, com confirmação | Menu Ações | Gestor | Igual | `workspace.test` |
| 18 | Reativar vacina | Botão na linha | Gestor | Menu da linha e ficha | `workspace.test` |
| 19 | Nova apresentação | Aba Apresentações | Gestor | Botão na visão geral e na ficha, já com a vacina escolhida | `forms.test` |
| 20 | Editar apresentação, inclusive com fatores travados | Menu Ações | Gestor | Igual, com o aviso de item em uso | `forms.test` |
| 21 | Desativar e reativar apresentação | Menu Ações e botão | Gestor | Igual, na ficha e na visão geral | `workspace.test` |
| 22 | Ações sem permissão aparecem desativadas, com o motivo | Menu Ações | Leitor | A ação não aparece (seção 09 do pedido). A API continua recusando | `workspace.test`, `catalog-workspace.e2e` |
| 23 | Registro ANVISA, GTIN, NCM, CEST, classificação, doses, frascos, validade depois de aberto, conservação | Linha da apresentação | Leitor | Ficha → Geral, no cartão da apresentação | `detail.test` |
| 24 | Selo "Falta o NCM" | Linha | Leitor | Indicador Cadastros incompletos e selo na apresentação | `detail.test` |
| 25 | Aviso "Em uso" | Linha | Leitor | Ficha → Geral e formulário | `detail.test` |
| 26 | "Usar os dados da nota" | Formulário | Gestor | Igual (`NoteHint` reaproveitado) | `tax-catalog.test` |
| 27 | Código do SI-PNI e fabricante por lista pesquisável | Formulário | Gestor | Igual (`RndsCodeField` reaproveitado) | `forms.test` |
| 28 | Uma linha do cartão sai de "Também conta para" ao virar a principal | Formulário | Gestor | Igual | `forms.test` |
| 29 | Conflito de edição e recarregar | Formulário | Gestor | Igual | `forms.test`, `catalog-workspace.e2e` |
| 30 | Nome, GTIN ou vacina inválidos com mensagem no campo | Formulário | Gestor | Igual, mais o aviso antes de salvar | `forms.test` |
| 31 | Insumos: lista, busca, situação, categoria, novo, editar, desativar e reativar | `?aba=insumos` | Leitor e Gestor | O mesmo componente, sem mudança | `consumables-screens.test`, `consumables.spec` |
| 32 | Links de outras telas | Central do estoque, Cadastro pendente, Insumos | Leitor | Continuam no mesmo endereço | testes existentes do estoque |
| 33 | Sem acesso, carregando, vazio e erro com nova tentativa | Página | Todos | Todos, e mais a falha de uma parte só | `workspace.test` |

Estados que a tela antiga não tinha e a nova tem: falha parcial (preço fora do ar, catálogo no ar), dado restrito (nunca zero) e cadastro
pendente do saldo inicial.

## 4. Relações conferidas com outros módulos

| Módulo | Ligação | Efeito desta entrega |
|---|---|---|
| Estoque e lotes | `stock_lots.product_id`, `stock_balances` | Só leitura |
| Cadastro pendente | `stock_pending_items.vaccine_id` | Só leitura: aparece como pendente, fora do disponível |
| Compras, notas e fornecedores | `purchase_order_items`, `stock_receipt_items`, `stock_supplier_codes` | Sem mudança |
| Transferências, perdas e custos | `stock_transfer_lines`, `stock_movements`, `stock_cost_positions` | Custo só em Gestão e com `stock.costs.read` |
| Vendas e caixa | `sale_items.vaccine_id`, `sale_prices.vaccine_id` | Novo atalho que preenche a tela de venda; a venda confere tudo de novo |
| Pacotes | `vaccine_package_items.vaccine_id` | Novo atalho que preenche o editor |
| Convênios | `company_contract_prices.vaccine_id` | Só leitura, com `companies.read` |
| Agendamentos | `appointment_items.vaccine_id` | Novo atalho que preenche a tela |
| Aplicações e cartão | `vaccine_applications`, `card_group`, `also_covers` | Sem mudança |
| RNDS | `rnds_outbox` | Só contagem por situação, sem paciente. Abrir ou editar o catálogo não envia nada |
| NFS-e e exportação contábil | Nome gravado na venda | Sem mudança |
| Auditoria | `audit_events` | A aba Histórico lê; as ações novas gravam |

Não existe no CRM: campanha comercial com preço próprio, tabela de preço por convênio fora do contrato e foto de apresentação. A linha
"Campanha" do cartão de vacinas é outra coisa.
