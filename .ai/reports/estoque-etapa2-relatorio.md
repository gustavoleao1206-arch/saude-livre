# Estoque de vacinas — relatório da etapa 2, automação operacional (08/12/2026)

Pedido do proprietário: "analisar, modernizar e aprimorar integralmente o módulo de estoque de vacinas", em cinco
etapas (ADR-0045). A etapa 2 cobre:
- a importação de XML;
- a identificação automática dos produtos;
- a conferência do recebimento;
- a baixa por aplicação;
- a integração com a agenda, os encaixes e os pacotes;
- as transferências e os inventários.

**Onde está:**
- **No `develop` e na `main`**, pela `feature/claude-estoque-inteligente`, com a API, os contratos 0.51.0, a migração
  `20261208160000` e as telas da T-0076 (Codex, revisada pelo Claude).
- **No ar?** Não. A produção espera o OK do proprietário e o backup do dono da VPS antes da migração. A etapa 1
  entrou no ar em 08/12, às 16:54, junto com a agenda M07c; a etapa 2 não foi junto.

## 1. Funcionalidades que já existiam

- **Recebimento pelo XML** (um por vez), pela DANFE em PDF ou foto (IA desligada no ar) e pela digitação.
- **Chave da NF-e única** entre os recebimentos não estornados.
- **Na entrada:** a validade curta confirmada, a temperatura de chegada, a recusa na porta e o aviso de preço acima
  de 5 % do pedido.
- **Casamento do item da nota com a apresentação:** pelo GTIN, depois pela ANVISA e por último pelo nome. Na DANFE, o
  nome escolhia sozinho quando batia com um só produto.
- **Baixa automática na aplicação:** consumo, frasco aberto, reserva consumida e RNDS. O estorno pode descartar a dose.
- **Reservas da agenda:** 7 dias antes, com a rotina de hora em hora. A reserva se libera ao remarcar, faltar ou
  cancelar. O pacote garante o direito à dose.
- **Transferências:** pedido, em trânsito, recebida, divergência e resolvida, com conferência no destino.
- **Inventário cego e conferência do dia**, com o frasco multidose aberto (ADR-0038).
- **Bloqueios:** manual, temperatura de chegada, quarentena, excursão de temperatura, recolhimento e perda pendente.

## 2. Funcionalidades preservadas

Tudo o que está acima continua igual. Em especial:
- **Saldo:** `stock_post()` segue como a única função que escreve o saldo, e o razão só recebe INSERT.
- **Lote vencido:** nunca volta ao disponível e não entra na aplicação, na reserva nem na transferência.
- **Inventário:** continua cego; o leitor não mostra o saldo esperado.
- **Agenda:** a reserva é dela. A central só lê, e remarcar, liberar ou trocar o lote continua na agenda.
- **Casamento:** a ordem GTIN → ANVISA continua valendo e ganhou o código do fornecedor na frente.

## 3. Funcionalidades melhoradas

- **Importação de XML:** vários arquivos de uma vez, numa fila na tela.
  - Cada nota é conferida e lançada como o seu próprio recebimento, com as mesmas regras.
  - A nota repetida na fila e a nota já lançada aparecem identificadas e não são lançadas de novo.
  - Sair da página com notas pendentes pede confirmação.
- **Leitura do XML:** guarda o código do produto no fornecedor (`cProd`), o GTIN, o NCM e o CFOP de cada item.
- **Identificação do produto:**
  1. o código memorizado do fornecedor;
  2. o GTIN;
  3. o registro ANVISA.

  A tela diz por qual dos três achou. **O nome nunca escolhe sozinho**: vira botões de sugestão, também na DANFE.
- **Conferência do recebimento:**
  - "Conferir com o leitor" marca cada lote conferido;
  - avisa a validade diferente da nota e o lote que não está na nota;
  - cada lote pode ficar **retido** com um motivo: as doses entram bloqueadas.
- **Aplicação:** o leitor escolhe o lote entre os que a API ofereceu. Um lote fora da lista limpa a escolha e explica
  o motivo (vencido, bloqueado, reservado para outra pessoa ou de outra vacina).
- **Inventário:** o leitor leva à linha do lote na contagem. Um lote que não está na lista vira "lote encontrado", com a
  validade e a apresentação preenchidas.
- **Transferência:**
  - o leitor põe o lote da origem no envio;
  - um lote que não está na lista é explicado (vencido, em quarentena, de outra unidade) sem entrar no envio.
- **Erro 6 corrigido:** recusar a perda de um lote vencido não devolve as doses ao disponível.
  - As doses passam do bloqueio da perda para um bloqueio novo, "Vencido, aguardando descarte", que só termina pelo
    descarte.
  - A troca é feita pela função `stock_block_move`, com dois lançamentos no razão e o saldo igual.

## 4. Funcionalidades novas

- **Leitor de código** (o leitor USB ou Bluetooth funciona como teclado):
  - lê o código GS1 do frasco ou da caixa (DataMatrix, GS1-128, com parênteses, Digital Link) e o EAN/GTIN;
  - tira o GTIN, o lote e a validade; o número de série é lido e descartado;
  - no celular, "Fotografar o código" usa a câmera do sistema e lê o código na foto, quando o navegador permite;
  - a câmera ao vivo continua bloqueada pela política de segurança do site.
- **Consulta pelo código** (em Lotes e vencimentos): o lote lido com o físico, o disponível, o reservado, o bloqueado
  e as origens do bloqueio.
- **Reservas** (`/estoque/reservas`):
  - **o que mostra:** as reservas ativas da agenda, com o horário, a situação, a vacina, o lote, a validade, há quanto
    tempo e se é de pacote;
  - **avisos:** horário passado, agendamento inativo, lote que vence antes do horário, lote com bloqueio e "reservado
    sem dono";
  - **links:** "Abrir na agenda" leva ao agendamento;
  - **o nome do paciente** só aparece para quem tem a permissão de pacientes.
- **Saídas** (`/estoque/saidas`):
  - **o que entra:** aplicações, perdas pelo motivo, ajustes de inventário, devoluções ao fornecedor e transferências
    enviadas;
  - **para cada uma:** a data, quem lançou, o lote, as doses e o documento de origem;
  - **totais e custo:** totais por tipo no período e os estornos de aplicação à parte. O custo só aparece para quem vê
    valores.
- **Códigos do fornecedor** (`/estoque/codigos-do-fornecedor`, catálogo da rede):
  - os vínculos memorizados: quem vinculou, quando, a última nota e o último uso;
  - "Desfazer vínculo", com confirmação.

## 5. Arquivos criados

- **Contratos:**
  - `packages/contracts/src/gs1.ts` e `gs1.test.ts`;
  - `stock-automation.ts`.
- **Banco:** `apps/api/prisma/migrations/20261208160000_estoque_etapa2_automacao/migration.sql`.
- **API:**
  - `apps/api/src/modules/stock/stock-automation.controller.ts` e `stock-automation.service.ts`;
  - `apps/api/test/supplies/stock-automation.e2e.test.ts`.
- **Web, rotas:** `apps/web/src/app/(app)/estoque/{reservas,saidas,codigos-do-fornecedor}/page.tsx`.
- **Web, telas:**
  - `features/stock/scan/{code-reader,inventory-reader,lookup}.tsx`;
  - `features/stock/automation/{common,receipt-queue,reservations,outflows,supplier-codes}.tsx`.
- **Web, API fictícia:** `apps/web/src/mocks/supplies/stock-automation.ts`.
- **Web, testes:**
  - `tests/stock/automation-{mock,application,count-transfer,pages,reader,receipts}.test.ts(x)`;
  - `tests/stock/product-code-photo.test.ts`.
- **Documentação:**
  - `.ai/prompts/codex/T-0076-automacao-do-estoque.md` e `.ai/scope/T-0076.json`;
  - `.ai/tasks/completed/T-0076-automacao-do-estoque.md`, `.ai/handoffs/T-0076-codex.md` e
    `.ai/reports/T-0076-review.md`;
  - este relatório e `estoque-etapa2-conciliacao.sql`.

## 6. Arquivos modificados

- **API:**
  - `receipts.service.ts`: aprende o código do fornecedor e retém o lote;
  - `stock-ops.service.ts`: o erro 6;
  - `stock-ledger.ts` e `stock-reads.service.ts`;
  - `stock.module.ts`, `schema.prisma` e `core/audit/masking.ts`;
  - a purga da rede: `scripts/platform/tenant-purge.ts`.
- **Testes da API:**
  - a matriz de isolamento (`test/isolation/routes.ts`);
  - RLS e purga;
  - fixtures.
- **Contratos:**
  - `stock.ts`, `nfe.ts`, `audit.ts` e `index.ts`;
  - o OpenAPI gerado;
  - `package.json` (0.51.0).
- **Web:**
  - `features/stock/data.ts`: a fachada e a leitura dos códigos na foto;
  - `lib/nfe/read-nfe-xml.ts`;
  - as telas `receipt-form`, `receipt-document`, `inventories`, `daily-check`, `transfers/create`, `center/lots`,
    `operations` e `shared`;
  - `features/applications/flow.tsx`;
  - os mocks do estoque;
  - a API fictícia dos E2E (`e2e/support/fake-supplies-api.ts`).
- **E2E:**
  - `e2e/stock.spec.ts`: as telas novas e a navegação;
  - `e2e/supplies-real.spec.ts`: o código do fornecedor aprendido, a leitura do frasco, as saídas e as reservas contra
    a API real.

## 7. Alterações no banco

- **`stock_receipt_items`:** ganha `supplier_code`, `gtin`, `ncm` e `cfop`. São colunas que aceitam vazio, com regra de
  formato.
- **`stock_supplier_codes`** (tabela nova):
  - o código do fornecedor ligado à apresentação e à unidade comercial;
  - único por rede, fornecedor e código;
  - com `tenant_id` e RLS forçada;
  - o papel da API só atualiza as colunas do vínculo;
  - entra na purga da rede.
- **`stock_blocks`:** ganha a origem `expired`.
- **`stock_block_move`** (função nova): SECURITY DEFINER, só nas redes que operam (ADR-0034).

## 8. Migrações

- **O que é:** só a `20261208160000_estoque_etapa2_automacao`, aditiva. Não muda nenhum saldo nem movimento existente.
- **Conciliação:** desfazer e refazer a migração deixa saldos, razão e bloqueios iguais (seção 20).
- **Produção:** precisa do backup do dono da VPS. As duas migrações da etapa 1 também ainda não estão no ar.

## 9. APIs

Todas pela sessão, com a unidade validada e permissão conferida no servidor:
- `POST /stock/scan` (`stock.read`): lê o código e devolve a leitura, as apresentações, os lotes da unidade com os
  saldos e os avisos.
- `POST /stock/receipts/match` (`stock.receive`): casa os itens da nota pelo código do fornecedor, pelo GTIN ou pela
  ANVISA; o nome só vem como sugestão.
- `GET /stock/supplier-codes` e `DELETE /stock/supplier-codes/:id` (`stock.catalog.manage` da rede).
- `GET /stock/reservations` (`stock.read`; o nome do paciente só com `patients.read`).
- `GET /stock/outflows` (`stock.read`; o custo só com `stock.costs.read`).
- `POST /stock/receipts`: aceita `supplierCode`, `gtin`, `ncm`, `cfop` e `holdReason` por lote.

## 10. Integrações

- **Agenda, encaixes e pacotes:** a central de reservas lê todas as reservas ativas da agenda, inclusive as dos
  encaixes. As de pacote aparecem marcadas.
  - Os avisos ajudam a resolver na agenda: o horário passado, o agendamento inativo, o lote que vence antes e o lote
    bloqueado.
  - O "reservado sem dono" compara o saldo com as reservas ativas.
- **Aplicação:** a baixa automática continua a mesma (ADR-0013). O leitor só ajuda a escolher o lote certo.
- **SEFAZ (DF-e):** não foi feita, porque depende do certificado A1 de cada CNPJ (decisão 1 do ADR-0045). A entrada
  continua pelo XML, pela DANFE e pela foto. Nada foi simulado.

## 11. Automações

- O vínculo do código do fornecedor nasce do recebimento lançado por uma pessoa. Ficam na auditoria:
  - o vínculo aprendido (`stock.supplier_code_learned`);
  - a mudança de um vínculo (`stock.supplier_code_changed`);
  - o vínculo desfeito (`stock.supplier_code_removed`).
- O casamento preenche a apresentação quando há uma resposta só. No conflito, mostra as opções e não escolhe.
- A recusa da perda de um lote vencido passa as doses ao bloqueio "Vencido, aguardando descarte", sem intervenção.
- Nada compra, muda preço ou lança sem uma pessoa confirmar.

## 12. Testes executados

Todos foram executados em 08/12/2026 com dados sintéticos, no banco de teste do estoque (`sl_integ_estoque_test`),
sem tocar no `sl_test`, no `sl_dev` nem na produção.

- **Contratos:** a bateria do vitest, com o leitor GS1 (`gs1.test.ts`) e os esquemas da automação.
- **API:** a bateria completa (161 arquivos). Os testes novos ou ampliados:
  - a automação do estoque (`stock-automation.e2e.test.ts`): leitura do código, casamento dos itens, vínculos do
    fornecedor, reservas, saídas e o bloqueio do vencido recusado na perda;
  - a matriz de isolamento entre redes, com as rotas novas;
  - o RLS da tabela nova e a eliminação de rede (`tenant-purge`).
- **Web:** a bateria completa do vitest (190 arquivos), com os cinco `automation-*.test.tsx`, a API fictícia
  (`automation-mock.test.ts`) e a leitura do XML com `cProd`, NCM e CFOP; lint, typecheck e Prettier.
- **E2E com a API fictícia:** todos os specs, no Chromium e no Firefox. O teste novo "automação do estoque" roda em 375,
  768 e 1440 px, nos temas claro e escuro, com o axe (acessibilidade):
  - a consulta pelo leitor;
  - as reservas, com o link para a agenda;
  - as saídas, com o filtro de tipo;
  - os códigos do fornecedor;
  - o Aplicador, que não vê "R$" nem o link dos códigos.
- **E2E de ponta a ponta:** a API de produção, o banco de teste e o navegador, com todos os specs. O teste novo de
  suprimentos lança um XML com `cProd`, NCM e CFOP e confere:
  - o código do fornecedor aprendido;
  - a leitura do frasco;
  - as saídas;
  - as reservas.
- **Segurança:**
  - o scope guard: os 30 arquivos do Codex estão no escopo;
  - o gitleaks em cada commit;
  - o `pnpm audit --prod --audit-level high`: 1 aviso baixo e os 3 já ignorados. A etapa não trouxe dependência nova;
  - a revisão do diff: nada no storage, nada no console, o código lido e o paciente nunca na URL.
- **Conciliação dos saldos** antes e depois da migração (item 20).

## 13. Resultados

| Bateria | Resultado |
|---|---|
| Contratos | 407 testes passaram |
| API | 1.655 passaram e 30 foram ignorados (os de sempre) |
| Web (vitest) | 3.298 testes passaram (190 arquivos) |
| E2E com a API fictícia | 358 de 358 na rodada completa; depois das últimas correções de texto, os 72 do estoque de novo, todos verdes |
| E2E de ponta a ponta | 93 passaram e 4 foram pulados (condições do dia e do ambiente, fora do estoque), em 9,4 min |
| Conciliação | nenhuma diferença (item 20) |

**O que a verificação achou e já está corrigido:**
1. **Conferência pelo leitor:** a validade diferente da nota marcava o lote como conferido. Agora só avisa
   (`f09bb3b1`).
2. **Um XML só:** com a fila, lançar deixou de abrir os detalhes do recebimento, como antes. O E2E pegou, e voltou a
   abrir (`4c7deff6`).
3. **Saídas:** ao gravar o período padrão na URL, a consulta se repetia e os totais piscavam. Isso também deixava um
   teste intermitente. Agora o resultado fica na tela (`55036ca7`).
4. **Singular e plural:** "1 doses", "1 lotes", "reservada há 1 dia" e afins, nas telas novas e nas da central.
5. **Limpeza do E2E de ponta a ponta:** não conhecia a tabela nova e parava antes do primeiro teste (`afb5fbe7`).
6. **Celular:**
   - a aba da página atual na navegação do estoque ficava fora da tela;
   - a lista vazia dos códigos mostrava um cabeçalho de tabela solto;
   - a leitura dizia "Validade Não informada".

**Fora do estoque:** o teste da consulta da Receita (`organization-receita`) falhou uma vez na primeira rodada e passou
nas seguintes. É uma corrida da consulta do CEP que já existia.

## 14. Limitações

- **A fila de XML fica na memória do navegador:** fechar a página perde a fila (a tela avisa). Os arquivos não são
  enviados nem guardados.
- **A foto do código:** depende de o navegador ler códigos (`BarcodeDetector`). Lê no Chrome e no Edge do Android e do
  Mac; não lê no Windows nem no Safari do iPhone. Sem isso, o botão não aparece, e o leitor ou a digitação continuam valendo.
- **O código lido não substitui a conferência:** a validade divergente avisa e não marca o lote como conferido.
- **Os filtros das reservas e das saídas:** montam as opções de unidade e vacina pela central do estoque, uma consulta a
  mais por tela.

## 15. Dependências externas

Nenhuma nova. O leitor de código é o próprio teclado (USB ou Bluetooth), e a foto usa o recurso do navegador. Nenhum
serviço pago ou pacote novo.

## 16. Pendências técnicas

- **Etapas seguintes:** 3 (inteligência comercial e financeira, com o erro 7), 4 (gestão sanitária) e 5 (inteligência
  gerencial), cada uma com o OK do proprietário.
- **Decisões do proprietário** (ADR-0045):
  - a consulta automática na SEFAZ (certificado A1);
  - o custo do repasse entre CNPJs (decisão 7).
- **Publicação da etapa 2:** a migração `20261208160000` e as telas, com o OK do proprietário e um backup novo. A
  etapa 1 e a agenda M07c estão no ar desde 08/12, 16:54 (`producao` cf39d19b).

## 17. Como usar

1. **Receber várias notas:** em Recebimentos → Novo, envie vários XML de uma vez.
   - Cada nota entra na fila e abre para conferência.
   - Confira a apresentação: o selo diz se veio do código do fornecedor, do GTIN ou da ANVISA.
   - Use "Conferir com o leitor" para bipar os frascos.
   - Retenha o lote com motivo, se precisar.
   - Confirme. A próxima nota abre sozinha.
2. **Na aplicação:** na escolha do lote, bipe o frasco.
3. **No inventário:** bipe o frasco para ir à linha do lote e informe a contagem.
4. **Na transferência:** bipe o frasco para pôr o lote no envio.
5. **Consultar um frasco:** em Lotes e vencimentos, "Consultar pelo código".
6. **Reservas:** no menu do estoque → Controle → Reservas. Os avisos filtram a lista, e "Abrir na agenda" resolve.
7. **Saídas:** no menu do estoque → Entradas e saídas → Saídas. Escolha o período e o tipo.
8. **Códigos do fornecedor:** no menu do estoque → Configurações (só o catálogo da rede).

## 18. Evidências (computador e celular)

As capturas vêm do E2E com a API fictícia (dados sintéticos), na branch integrada, com o perfil Administrador, em
1440, 768 e 375 px, nos temas claro e escuro:
- **Consulta pelo código** (`/estoque/lotes`): o frasco lido, a apresentação, a validade e os saldos (físico,
  disponível, reservado e bloqueado);
- **Reservas:** os números, os avisos, a vacina, as reservas com o link "Abrir na agenda" e o selo de pacote;
- **Saídas:** o período, o tipo "Perda", os totais, o custo e os estornos de aplicação à parte;
- **Códigos do fornecedor:** o filtro e os vínculos.

O mesmo teste confere que o Aplicador não vê "R$" nas saídas nem o link dos códigos. As imagens foram enviadas ao
proprietário junto com este relatório.

## 19. Medidas de integridade

- **Sem saldo negativo e sem duplicidade:** as regras do banco continuam.
  - A chave da NF-e é única entre os recebimentos não estornados.
  - A fila marca a repetida e a já lançada.
  - O vínculo do código do fornecedor é único por fornecedor e código.
- **Sem movimento sem auditoria:** o razão só recebe INSERT.
  - A troca de bloqueio (`stock_block_move`) faz dois lançamentos.
  - O vínculo aprendido, mudado ou desfeito fica na auditoria.
- **Sem baixa duplicada:** a baixa da aplicação não mudou.
- **Sem lote vencido ou em quarentena na aplicação:**
  - o leitor só escolhe entre os lotes que a API ofereceu;
  - o vencido recusado na perda fica bloqueado até o descarte (erro 6).
- **Reserva não é saída:** as reservas ficam numa tela própria e não entram nas saídas. A divergência diz que a reserva
  não é saída física.
- **Nada automático sem aprovação:** nenhum preço, compra ou recebimento sem uma pessoa.
- **Sem indicador fictício:** cada número vem do saldo, do razão e das reservas na hora. O que não tem custo aparece
  como "sem custo de entrada".
- **Sem integração simulada:** a SEFAZ não foi simulada, e a câmera ao vivo não foi liberada.
- **Sem botão que não faz nada:** os E2E percorrem as telas novas e os links.
- **Dados pessoais:**
  - o nome do paciente só com permissão;
  - o código lido não vai para a URL, o console nem o armazenamento;
  - as saídas não mostram o paciente.

## 20. Conciliação dos saldos antes e depois

**Onde:** no banco que o E2E de ponta a ponta deixou (dados sintéticos de recebimentos, aplicações, transferências,
perdas, inventários e da etapa 2).

**O que a etapa 2 gravou ali:**
- 1 código do fornecedor aprendido;
- 1 item de nota com o código, o GTIN e o NCM;
- nenhum bloqueio "vencido" (o caso é coberto pelos testes da API).

**Como:** numa transação desfeita no fim (o banco não mudou):
1. a fotografia com a migração;
2. a migração desfeita (a função, a tabela, as colunas e a regra das origens), e a fotografia "antes";
3. a migração aplicada de novo pelo próprio arquivo, e a fotografia "depois".

| Fase | Redes | Unidades | Saldos | Físico | Reservado | Bloqueado | Movimentos | Divergências | Inválidos | Bloqueios abertos |
|---|---|---|---|---|---|---|---|---|---|---|
| Com a migração | 1 | 4 | 6 | 49 | 1 | 2 | 23 | 0 | 0 | 1 (2 doses) |
| Antes | 1 | 4 | 6 | 49 | 1 | 2 | 23 | 0 | 0 | 1 (2 doses) |
| Depois | 1 | 4 | 6 | 49 | 1 | 2 | 23 | 0 | 0 | 1 (2 doses) |

**Resultado:**
- **Unidade a unidade:** não há diferença entre antes e depois.
- **Saldo e razão:** nas 4 unidades, o saldo é igual à soma do razão, no físico, no reservado e no bloqueado.
- **Bloqueios:** nas 4 unidades, o bloqueado é igual à soma dos bloqueios abertos.
- **Conferências:** a `stock_ledger_divergences()` não acha nada, e nenhum saldo é negativo ou impossível.

A migração não mexe em saldo nem no razão: ela cria a tabela dos vínculos, as colunas fiscais do item e a função da
troca de bloqueio, e amplia a regra das origens. O script fica em `.ai/reports/estoque-etapa2-conciliacao.sql`. Na
produção, a mesma conferência vale antes e depois da migração, com o backup do dono da VPS.
