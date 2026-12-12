# Estoque de vacinas — relatório da etapa 4, gestão sanitária (11/12/2026)

Pedido do proprietário: "analisar, modernizar e aprimorar integralmente o módulo de estoque de vacinas", em cinco
etapas (ADR-0045). A etapa 4 (seções 10 e 36 a 39 do pedido, e os relatórios sanitários da seção 43) cobre:
- o vencido bloqueado sozinho, sem descarte automático;
- a quarentena sanitária com a avaliação técnica;
- a rede de frio: cadastro do equipamento, ocorrências, lotes guardados e gráfico;
- as perdas, a destinação formal dos descartes e os arquivos;
- a rastreabilidade do lote e o relatório do recolhimento;
- os relatórios sanitários.

**Regra da etapa:** bloquear é fácil e liberar é difícil. Quem está no estoque bloqueia na hora; só o profissional
autorizado (`stock.quality.release`) libera, com a avaliação técnica registrada. O sistema nunca decide sozinho que
uma dose continua boa (seção 38) e nunca descarta sozinho (seção 10).

**Onde está:** na branch `feature/claude-estoque-inteligente`, levada à `develop` (merge `--no-ff`) e, com a CI verde,
à `main` em 11/12/2026; os commits ficam no `DEVELOPMENT_STATUS.md`. No ar desde 11/12/2026, às 21h45 (`producao` 8f269dcf), com o backup
e o OK do proprietário; a migração `20261209180000` rodou na subida.

## 1. Funcionalidades que já existiam

- **Rede de frio** (M04): equipamentos com a faixa de temperatura travada na primeira leitura, leituras registradas na
  tela e o alerta de leitura fora da faixa.
- **Bloqueios:** o manual, os de qualidade (temperatura na chegada e excursão de temperatura), o do recolhimento e,
  desde a etapa 2, o do vencido, sempre com o físico contado e as reservas da agenda tentando outro lote pelo FEFO.
- **Recolhimento** em toda a rede, pelo lote e pela vacina ou pelo fabricante.
- **Perdas** com os motivos do catálogo; acima de 10 doses no dia, o pedido de perda aprovado por outra pessoa, com as
  doses bloqueadas até a decisão.
- **Rastreio das pessoas vacinadas por lote** e o **relatório de perdas** no catálogo de relatórios.

## 2. Funcionalidades preservadas

- **Saldo:** `stock_post()` segue como a única função que escreve o saldo; o razão só recebe INSERT; correções por
  estorno.
- **Perda acima do limite:** continua virando pedido, aprovado por outra pessoa (`stock.adjust`), também quando vem da
  avaliação técnica.
- **Recolhimento:** lote em recolhimento continua sem voltar ao disponível; o descarte continua pela perda.
- **Agenda:** a liberação das reservas e a nova tentativa pelo FEFO são as de sempre; a etapa só passa a guardar quais
  itens o bloqueio afetou.
- **Leituras de temperatura:** a faixa travada e o registro manual não mudaram.

## 3. Funcionalidades melhoradas

- **Bloqueios de temperatura** (chegada fora da faixa e excursão): agora terminam só pela avaliação técnica, como a
  quarentena. A liberação simples e a perda direta respondem `stock.evaluation_required`.
- **Motivos de perda:** avaria, falha de conservação, falha de transporte, extravio, perda técnica e descarte
  autorizado, além dos de antes. **Rótulo:** `broken` passou de "Quebra ou avaria" a "Quebra". O código não mudou, então
  as perdas antigas com esse motivo aparecem como "Quebra" (nelas, não dá para separar a quebra da avaria).
- **Cadastro do equipamento:** fabricante, modelo, número de série, capacidade, localização, instalação, responsável
  técnico, energia de reserva e plano de contingência, todos opcionais.
- **Relatório de perdas:** também por fornecedor (quando o lote tem recebimento).
- **Sugestão de compra:** mostra a perda por vencimento dos últimos 90 dias de cada vacina e avisa quando passa de 10 %
  do uso. É informação; a conta da compra não muda.
- **Doses comprometidas (§52):** num bloqueio com um pedido pendente (perda acima do limite ou devolução ao
  fornecedor), as doses do pedido ficam presas a ele. A avaliação, a liberação simples, a perda e a devolução com esse
  bloqueio só usam o resto. Antes, a liberação simples, a perda e a devolução não descontavam o pedido pendente.

## 4. Funcionalidades novas

Backend e contratos pelo Claude; telas pelo Codex (T-0081 e T-0082), revisadas e ajustadas pelo Claude.
- **Quarentena** (Estoque → Bloqueios → "Pôr em quarentena"): lote, doses e o motivo (alteração de temperatura,
  suspeita de comprometimento, avaria, problema de transporte, divergência de recebimento, suspeita de irregularidade,
  determinação do responsável técnico, outro). As doses saem do disponível na hora; o físico não muda.
- **Detalhe do bloqueio** (`/estoque/bloqueios/[id]`): o bloqueio, o histórico das avaliações (com os arquivos de cada
  uma) e os agendamentos afetados, com o que aconteceu com cada um (outro lote reservado ou sem reserva).
- **Avaliação técnica** ("Avaliar", só com `stock.quality.release`): a decisão (liberar para uso ou descartar) não vem
  marcada; doses, justificativa, documento que sustenta a decisão e, no descarte, o motivo da perda. Liberar pede o
  aceite "A liberação é uma decisão técnica sua…". Descarte acima do limite do dia vira pedido em Aprovações.
- **Rede de frio:** o cadastro completo do equipamento; "Registro manual — última medição em…"; o gráfico das
  temperaturas com a tabela; as ocorrências (manutenção, calibração, falha de energia, porta aberta, transferência
  emergencial, verificação da bateria, outra), com a próxima data e o certificado em arquivo; os lotes guardados no
  equipamento ("Guardar lote neste equipamento").
- **Leitura fora da faixa:** a tela oferece "Pôr em quarentena os lotes deste equipamento", com os lotes do equipamento
  já marcados; nada é bloqueado antes da confirmação.
- **Perdas** (`/estoque/perdas`): a central por período e unidade — total, taxa de perda, custo (só com
  `stock.costs.read`), doses sem custo, aguardando destinação; por mês, ano, vacina, unidade, motivo e fornecedor,
  com gráfico e tabela.
- **Descartes** (`/estoque/descartes`): as perdas físicas aguardando destinação, o registro do descarte (destino,
  empresa, CNPJ, manifesto, data), o comprovante em arquivo e o cancelamento com motivo (`stock.adjust`).
- **Rastreio do lote** (Lotes e vencimentos → "Rastrear"): da compra ao destino — recebimentos, posição por unidade,
  transferências, bloqueios e avaliações, recolhimentos, descartes, aplicações por unidade e, com `applications.read`,
  as pessoas vacinadas. Imprime; a consulta com pessoas fica na auditoria.
- **Relatório do recolhimento** (Recolhimentos → "Relatório"): em cada unidade, as doses em mãos e bloqueadas, os
  agendamentos que perderam a reserva (e quantos ficaram sem dose) e as aplicações antes do recolhimento; com
  `applications.read` e `patients.read`, as pessoas vacinadas (nome, telefone, data, profissional) para a equipe
  avisar. Imprime.
- **Arquivos:** laudo da avaliação, certificado da ocorrência e comprovante do descarte (PDF, JPEG, PNG ou WebP, até
  5 MB, 5 por registro), baixados sempre como anexo.
- **Vencido sozinho bloqueado** (rotina de hora em hora) e "Aguardando descarte" até a perda e o registro do destino.
- **Alertas:** quarentena aguardando avaliação (crítico) e calibração ou manutenção vencida (aviso).
- **Relatórios sanitários** (categoria "Regulatório"): mapa de temperatura, ocorrências de conservação, quarentena e
  descartes.

## 5. Arquivos criados

- **Banco:** `apps/api/prisma/migrations/20261209180000_estoque_etapa4_gestao_sanitaria/migration.sql`.
- **Contratos:** `packages/contracts/src/stock-sanitary.ts` e `stock-sanitary.test.ts`.
- **API** (`apps/api/src/modules/stock/`): `stock-sanitary.controller.ts`, `stock-sanitary.service.ts`,
  `stock-trace.service.ts`, `stock-expiry.service.ts`, `stock-attachments.ts`, `lot-locations.ts`; e
  `modules/reports/definitions/sanitary-reports.ts`.
- **Testes da API:** `test/supplies/stock-sanitary.e2e.test.ts`, `test/support/sanitary.ts` e `sanitary-api.ts`.
- **Telas** (`apps/web/src/`):
  - rotas `estoque/bloqueios/[id]`, `estoque/perdas`, `estoque/descartes`, `estoque/lotes/[id]/rastreio` e
    `estoque/recolhimentos/[id]/relatorio`;
  - `features/stock/quality/{detail,quarantine,states}.tsx`;
  - `features/stock/cold-chain/{equipment,events,lots,chart,quarantine}.tsx` e `time.ts`;
  - `features/stock/sanitary/{common,losses,disposals,reports}.tsx` e `print.css`;
  - `features/stock/attachments/index.tsx`;
  - `mocks/supplies/stock-sanitary.ts`.
- **Testes do web:** `tests/stock/{quality-screens,cold-chain-screens,sanitary-losses,sanitary-disposals,
  sanitary-reports,attachments-files}.test.tsx`, `tests/stock/sanitary-mock.test.ts` e
  `tests/supplies/suggestions/expiry-loss.test.tsx`.
- **Processo:** prompts, tarefas, escopos, handoffs e pareceres de T-0081 e T-0082 (`.ai/`) e
  `.ai/reports/estoque-etapa4-conciliacao.sql`.

## 6. Arquivos modificados

- **Contratos:** `stock.ts` (quarentena, motivos de perda, cadastro do equipamento), `reports.ts`, `audit.ts`,
  `problems.ts`, `purchase-suggestions.ts`, `index.ts`, OpenAPI e tipos gerados; versão 0.54.0.
- **API:** `schema.prisma`; `stock-ops.service.ts` e `stock-ledger.ts` (avaliação, doses comprometidas, bloqueios de
  temperatura só pela avaliação); `cold-chain.service.ts`; `stock-alerts.service.ts`; `stock.controller.ts` e
  `stock.module.ts`; `purchase-suggestions.service.ts` (perda por vencimento); relatórios (`definition.ts`,
  `stock-reports.ts`, `reports.service.ts`); `bootstrap.ts` (a rotina do vencido); `core/audit/masking.ts`;
  `core/pagination/cursor.ts`; a exportação e a purga da rede.
- **Testes da API:** isolamento (rotas e RLS), purga, relatórios, `stock.e2e.test.ts` e os apoios `db.ts` e
  `full-tenant.ts`.
- **Web:** `features/stock/{data,cold-chain-data,operations,cold-chain,shared}.tsx|ts`, `center/{lots,alert-href}`,
  `purchases/suggestions/table.tsx`; a API fictícia (`mocks/supplies/*`, `e2e/support/fake-*.ts`) e os testes das
  telas que já existiam.
- **E2E:** `e2e/stock.spec.ts` (dois cenários novos, em claro e escuro, 375, 768 e 1440 px) e
  `e2e/supplies-real.spec.ts` (o cenário 10, de ponta a ponta).
- **Documentos:** ADR-0045, `CHANGELOG` dos contratos, `scripts/lib/tenant-data.sh` (limpeza das tabelas novas) e o
  roteiro de homologação `docs/homologacao/05-m09-pacotes.md`.

## 7. Alterações no banco

Todas as tabelas novas têm `tenant_id`, RLS forçada, entram na purga da rede e na matriz de isolamento:
- `stock_block_evaluations`: a avaliação técnica (decisão, doses, justificativa, evidência, motivo da perda, o
  movimento `unblock` ou o pedido de perda). Só inclusão.
- `stock_block_appointment_items`: os itens de agendamento cujas reservas o bloqueio liberou. Só inclusão; se o item
  ganhou outra reserva é lido na hora, nunca gravado.
- `cold_equipment_events`: as ocorrências do equipamento (manutenção, calibração, falha de energia, abertura de porta,
  transferência emergencial, verificação da bateria, outra), com início, fim, descrição, próxima data e certificado.
  Só inclusão.
- `stock_lot_locations`: em que equipamento fica cada lote da unidade (um por unidade e lote). Só o equipamento, a data
  e quem mudou podem ser atualizados.
- `stock_disposals` e `stock_disposal_items`: o registro do descarte (destino, empresa, CNPJ, manifesto, data) e as
  perdas que ele cobre. **Gatilhos:** o descarte nasce ativo e só se cancela, uma vez; o item só se desliga com o
  descarte cancelado; uma perda está em um descarte ativo só (índice único parcial).
- `stock_attachments`: os arquivos (PDF, JPEG, PNG, WebP, até 5 MB), com o SHA-256. Só inclusão; o papel de leitura
  não lê o conteúdo.
- **Colunas novas** que aceitam vazio: o cadastro em `cold_equipments`; `quarantine_reason`, `equipment_id` e
  `reading_id` em `stock_blocks`.
- **CHECK** dos motivos de perda ampliado em `stock_requests` (o pedido de perda).
- **Permissões do papel da API:** só INSERT nas tabelas só de inclusão; UPDATE apenas nas colunas que mudam.

## 8. Migrações

- **O que é:** só a `20261209180000_estoque_etapa4_gestao_sanitaria`, aditiva. Não muda saldo, movimento, bloqueio,
  pedido nem reserva.
- **Depois de subir:** a primeira passada da rotina do vencido (15 minutos depois) põe num bloqueio `expired` as doses
  livres ou reservadas dos lotes já vencidos. Muda o bloqueado, nunca o físico. A conciliação (item 20) confere isso.
- **Produção:** precisa do backup do dono da VPS. A migração da etapa 3 (`20261209100000`) está no ar desde 09/12.

## 9. APIs

Todas pela sessão, com a unidade validada e a permissão conferida no servidor (contratos 0.54.0):
- `GET /stock/blocks/:id` (`stock.read`): o detalhe do bloqueio, as avaliações e os agendamentos afetados (o nome da
  pessoa só com `patients.read` na unidade); `canEvaluate` diz se a pessoa avalia.
- `POST /stock/blocks/:id/evaluations` (`stock.quality.release`, `Idempotency-Key`): liberar ou descartar, com a
  justificativa e a evidência.
- `POST /stock/blocks` passou a aceitar a quarentena com o motivo, o equipamento e a leitura (`stock.block` ou
  `stock.quality.release`).
- `PUT /stock/lot-locations` (`stock.temperature.record`): o equipamento do lote, com auditoria.
- `GET /stock/losses/summary` (`stock.read`; o valor só com `stock.costs.read`): a central de perdas.
- `GET /stock/disposals/pending`, `GET /stock/disposals`, `POST /stock/disposals` (`stock.loss`) e
  `POST /stock/disposals/:id/cancel` (`stock.adjust`, com o motivo).
- `GET /stock/lots/:id/trace` (`stock.read`; as pessoas só com `applications.read`, com auditoria): a rastreabilidade.
- `GET /stock/recalls/:id/report` (`stock.read`; as pessoas só com `applications.read` e `patients.read`, com
  auditoria): o relatório do recolhimento.
- `GET /stock/attachments`, `POST /stock/attachments` (a permissão de criar o registro) e
  `GET /stock/attachments/:id/file` (`stock.read`, com o cabeçalho anti-CSRF; sai como anexo, nunca exibido).
- `GET` e `POST /cold-equipments/:id/events` (gravar: `stock.temperature.record`) e `GET /cold-equipments/:id/lots`.
- **Alertas novos:** quarentena aguardando a avaliação técnica (crítico) e calibração ou manutenção vencida (aviso).
- **Relatórios novos** (categoria "Regulatório"): mapa de temperatura, ocorrências de conservação, quarentena e
  descartes.

## 10. Integrações

- **Agenda:** o bloqueio libera as reservas que não cabem (as de horário mais distante primeiro) e a agenda tenta outro
  lote pelo FEFO, como antes. O detalhe do bloqueio mostra o que aconteceu com cada agendamento.
- **Compras:** a sugestão mostra a perda por vencimento; a conta não muda.
- **Relatórios:** os quatro relatórios sanitários entram no catálogo, com impressão e exportação.
- **Exportação completa da rede (M15):** sai a linha de cada arquivo (nome, tipo, tamanho e SHA-256), não o conteúdo,
  como o logotipo da marca.
- **Aviso aos pacientes no recolhimento:** não existe. O relatório lista as pessoas para a equipe entrar em contato; o
  canal automático depende da decisão 2 (WhatsApp). **Nada foi simulado.**
- **Sensores de temperatura:** não há. A tela diz "registro manual" e mostra a última medição (decisão 3).

## 11. Automações

- **Rotina do vencido** (de hora em hora; a primeira passada 15 minutos depois de subir): bloqueia as doses livres ou
  reservadas de todo lote vencido no dia da unidade, sem autor ("Sistema"), com auditoria só de contagens. O lote fica
  "Aguardando descarte" até a perda ser registrada. **Nada é descartado pela rotina.**
- **Alertas** recalculados a cada leitura da central: quarentena aguardando avaliação e calibração ou manutenção vencida.
- **Nenhuma ação sozinha:** nenhuma dose volta ao uso sem a avaliação de uma pessoa; nenhum descarte sem o registro; a
  quarentena dos lotes depois de uma leitura fora da faixa é oferecida na tela, já marcada, e a pessoa confirma.
- Ficam na auditoria: a quarentena, a avaliação, o lote no equipamento, a ocorrência, o descarte e o cancelamento, o
  arquivo enviado, o rastreio com pessoas e o relatório do recolhimento com pessoas.

## 12. Testes executados

Todos foram executados em 11/12/2026 com dados sintéticos. O banco era o de teste do estoque
(`sl_integ_estoque_test`); o `sl_test`, o `sl_dev` e a produção não foram tocados.

- **Contratos:** a bateria do vitest, com os esquemas novos (`stock-sanitary.test.ts`, 10 casos: a avaliação, a
  quarentena, o descarte, a ocorrência, o arquivo e a central de perdas).
- **API:** a bateria completa. Os testes novos:
  - `stock-sanitary.e2e.test.ts` (10 casos): a quarentena e a avaliação (liberar e descartar, com as permissões e a
    idempotência), os bloqueios de temperatura só pela avaliação, a rotina do vencido sem descarte, as ocorrências e o
    lote no equipamento, os descartes e o cancelamento, os arquivos (tipo pelo conteúdo, limite, download como
    anexo), o rastreio e o relatório do recolhimento com e sem as pessoas, e as doses comprometidas (§52);
  - a matriz de isolamento entre redes (as rotas novas), o RLS das 7 tabelas novas e a eliminação de rede;
  - os relatórios sanitários no catálogo e a perda por vencimento na sugestão de compra;
  - depois da última mudança no `postStock`, os testes do estoque e da agenda de novo (6 arquivos, 47 casos).
- **Web:** a bateria completa do vitest, com:
  - os testes das telas novas: `quality-screens` (8), `cold-chain-screens` (8), `sanitary-losses` (5),
    `sanitary-disposals` (5), `sanitary-reports` (4), `attachments-files` (5) e `expiry-loss` (1);
  - a API fictícia (`sanitary-mock.test.ts`, 12) e a camada de dados;
  - lint, typecheck e Prettier.
- **O que a CI roda, antes de enviar:** `pnpm format:check`, `pnpm lint` e `pnpm typecheck` na raiz, e o OpenAPI
  regerado sem diferença.
- **E2E com a API fictícia:** todos os specs, no Chromium e no Firefox. Os testes novos rodam em 375, 768 e 1440 px,
  nos temas claro e escuro, com o axe (acessibilidade) e sem rolagem horizontal:
  - "leitura fora da faixa": o lote guardado no equipamento, a leitura fora da faixa, a quarentena oferecida com o
    lote já marcado e confirmada, o cartão sem "Ações" (nada de liberação simples), a avaliação técnica com a decisão
    sem marcar, o aceite da liberação e o laudo enviado como arquivo. A tela diz "Registro manual" e nunca "tempo
    real";
  - "gestão sanitária": a central de perdas, o descarte da quebra do DEMO-6 com o comprovante, o rastreio do lote e o
    relatório do recolhimento;
  - "Perdas" e "Descartes" entraram na volta pela subnavegação, com o axe em cada tela.
- **E2E de ponta a ponta:** a API de produção, o banco de teste e o navegador, com todos os specs. O cenário novo
  (`supplies-real.spec.ts`, item 10) passa por:
  - a quarentena pela tela, conferida no saldo e na lista;
  - a liberação simples recusada (`stock.evaluation_required`);
  - a avaliação que descarta 3 doses, com o laudo em arquivo;
  - o descarte com o manifesto em arquivo, conferido pela API, e o download como anexo (`nosniff`);
  - o rastreio do lote (pela tela e pela API), o relatório do recolhimento e a central de perdas.
- **Segurança:**
  - o scope guard das branches do Codex (T-0081 e T-0082), com os escopos `[id]` escapados;
  - o gitleaks em cada commit;
  - a revisão do diff: nada no storage, nada no console, as pessoas só com as permissões, só ids na URL, os arquivos
    como anexo.
- **Conciliação dos saldos** antes e depois da migração (item 20).

## 13. Resultados

| Bateria | Resultado |
|---|---|
| Contratos | 434 testes passaram (30 arquivos) |
| API | 1.722 passaram e 30 foram ignorados (os de sempre), em 164 arquivos. Depois, o teste novo da perda por vencimento (o arquivo da sugestão de compra, 3 de 3) e, com o `postStock` final, o estoque e a agenda (47 de 47) |
| Web (vitest) | 3.492 testes passaram (204 arquivos) |
| E2E com a API fictícia | 375 de 379 na rodada completa (2 pulados). Uma falha foi carga: "Aplicador corrige leitura…" a 375 px passou 12 vezes seguidas sozinho. A outra, "cartão CNPJ", em `organization-receita`, fica fora do estoque (seção 16) |
| E2E de ponta a ponta | 97 passaram e 4 foram pulados (condições do dia e do ambiente, fora do estoque), em 9,5 min; antes, só suprimentos: 40 de 40 |
| Conciliação | nenhuma diferença (item 20) |

**O que a verificação achou e já está corrigido:**
1. **Acessibilidade dos gráficos** (axe, `aria-prohibited-attr`): o gráfico das temperaturas e o das perdas tinham o
   rótulo num elemento sem papel. Agora têm `role="img"`, com o rótulo que manda para a tabela.
2. **Singular e plural:** "1 perda selecionada · 2 doses" nos descartes e "1 dose disponível" na quarentena, além dos
   da revisão das telas ("1 agendamento afetado" e as doses vencidas na sugestão de compra).
3. **Lint da API:** o autor vazio no `postStock` (para a rotina do vencido) deixou sobrando duas conversões de tipo no
   código da agenda. O `postStock` voltou a exigir o autor, e a rotina usa `postStockBySystem`. A agenda não mudou.
4. **Teste que faltava:** a perda por vencimento na sugestão de compra só tinha teste na tela. Agora tem na API.
5. **Teste do financeiro vencido** (fora do estoque, seção 16): corrigido só no teste, num commit à parte.

## 14. Limitações

- **Inventário por equipamento** (seção 35): depende do lote no equipamento, que nasce nesta etapa; fica para depois.
- **Sensores e "tempo real":** não há sensor; tudo é registro manual (decisão 3).
- **Aviso aos pacientes:** feito pela equipe com o relatório do recolhimento (decisão 2).
- **Arquivos:** guardados no banco (até 5 MB, 5 por registro). A exportação completa leva só os dados de cada arquivo.
- **Custo das perdas:** pela média dos recebimentos do lote; sem recebimento, a perda aparece sem valor ("não
  atribuível" ao fornecedor).
- **Divergência de inventário:** vem dos ajustes negativos do inventário aprovado; não é lançada como perda.

## 15. Dependências externas

Nenhuma nova. Nenhum serviço pago, pacote novo ou chamada externa.

## 16. Pendências técnicas

- **Etapa 5** (inteligência gerencial): só com um novo OK do proprietário.
- **Decisões do proprietário** (ADR-0045): sensores (3), canal do aviso aos pacientes (2) e as demais da lista.
- **Publicação da etapa 4:** feita em 11/12, às 21h45 (`producao` 8f269dcf, build `Oi6i5qKy`), com o backup e o OK
  do proprietário; a migração `20261209180000` rodou na subida.
- **Envio de arquivos no web:** o middleware da intenção (`intentKeyMiddleware`, em `src/lib/api`) lê o corpo como
  texto quando há `Idempotency-Key`, o que estragaria um arquivo. O envio contorna isso pondo a chave num middleware
  próprio, depois dele. A correção geral (pular corpos que não são texto) fica registrada para uma próxima revisão do
  cliente.
- **Fora do estoque:**
  - **Teste do financeiro com data vencida:** `finance-titles.e2e.test.ts` lançava o título para 10/12/2026 e esperava
    "não vencido". Desde 11/12 falhava e deixaria a CI vermelha para qualquer envio. Com o OK da sessão principal, foi
    corrigido num commit à parte, só no teste: as datas que precisam estar no futuro foram para 2099/2100. O vencido é
    pelo `now()` do banco, não pelo relógio do teste. O código do financeiro não mudou.
  - **Outras datas fixas nos testes da API** que podem vencer do mesmo jeito (candidatas; nenhuma falha hoje):
    - `commerce/settlements.e2e.test.ts`: títulos com vencimento em 10/12 e 15/12/2026 e o fluxo de caixa de 2026
      (`from=2026-01-01&to=2026-12-31`), com o previsto e o vencido conferidos;
    - `commerce/finance-document-reading.e2e.test.ts`: vencimentos em 10, 20 e 21/12/2026 (a leitura do código de
      barras usa a data de referência do próprio teste, 03/12);
    - `support/commerce.ts` e `support/fixtures.ts`: títulos e planos com vencimento em 10/12 e 31/12/2026;
    - `isolation/routes.ts`: vencimentos em 10/12 e 31/12/2026 e um boleto de 28/12/2026;
    - `support/applications.ts`: o certificado A1 da matriz de RLS vale até 01/01/2027 (o fiscal compara a validade
      com o relógio);
    - `supplies/receipt-document-reading.e2e.test.ts`: lote com validade 30/06/2027.
    A correção, quando for preciso, é a mesma: datas bem no futuro, ou calculadas a partir de hoje no fuso da unidade.
  - **E2E com a API fictícia, tela de unidades:** "cartão CNPJ… atualizar pela Receita" (`organization-receita.spec.ts`)
    falha às vezes porque o menu "Ações" se fecha quando a lista recarrega. A etapa não mexe nessa tela; é a mesma
    família da corrida do CEP registrada nas etapas 2 e 3.

## 17. Como usar

- **Pôr em quarentena:** Estoque → Bloqueios → "Pôr em quarentena". Escolha o lote, as doses e o motivo; confirme.
- **Avaliar:** no cartão do bloqueio, "Avaliar" abre o detalhe; "Avaliar" de novo abre a avaliação técnica. Escolha a
  decisão, as doses, escreva a justificativa e o documento; no descarte, o motivo da perda. Depois, em "Arquivos" da
  avaliação, envie o laudo.
- **Leitura fora da faixa:** em Cadeia de frio → equipamento, "Registrar leitura". Fora da faixa, "Pôr em quarentena os
  lotes deste equipamento" mostra os lotes marcados; confira e confirme.
- **Onde fica o lote:** no equipamento, "Guardar lote neste equipamento".
- **Ocorrência:** no equipamento, "Registrar ocorrência"; o certificado vai em "Arquivos" da ocorrência.
- **Descartar:** Estoque → Descartes. Marque as perdas, "Registrar descarte", preencha o destino e confirme; no
  detalhe, envie o manifesto ou certificado.
- **Perdas:** Estoque → Perdas, com o período e a unidade.
- **Rastrear:** Lotes e vencimentos → "Rastrear" no lote. "Imprimir" gera a folha.
- **Recolhimento:** Recolhimentos → "Relatório"; a equipe avisa os pacientes pela lista.

## 18. Evidências (computador e celular)

As capturas vêm do E2E com a API fictícia (dados sintéticos), na branch integrada, com o perfil Administrador, em
1440 px no tema claro (computador) e 375 px no tema escuro (celular):
1. **Bloqueios**, com a quarentena e o botão "Pôr em quarentena";
2. **Detalhe do bloqueio**: a origem, as doses, "Aguardando avaliação técnica", os agendamentos afetados e o
   histórico das avaliações;
3. **Avaliação técnica**: a decisão, as doses, a justificativa, o documento e o aceite da liberação;
4. **Equipamento da rede de frio**: "Registro manual — última medição em…", o cadastro, o gráfico com a tabela, as
   ocorrências e os lotes guardados;
5. **Perdas**: os filtros, o resumo, as abas (mês, ano, vacina, unidade, motivo, fornecedor), o gráfico e a tabela;
6. **Registrar descarte**: as perdas escolhidas, o destino, a empresa, o CNPJ e o manifesto;
7. **Rastreio do lote**: da compra ao destino, com "Imprimir";
8. **Relatório do recolhimento**, com o aviso de que a equipe faz o contato.

O teste de ponta a ponta passa pelas mesmas telas com a API real. As imagens foram enviadas ao proprietário junto com
este relatório.

## 19. Medidas de integridade

- **Sem saldo negativo e sem movimento sem auditoria:** a liberação e o descarte da avaliação passam pelo
  `stock_post()`; a avaliação guarda o movimento ou o pedido (o banco exige).
- **Sem baixa em duplicidade:** uma perda entra em um descarte ativo só; as doses de um pedido pendente não entram em
  outra perda, liberação, avaliação ou devolução; toda gravação pede a `Idempotency-Key`.
- **Sem aplicar vacina vencida ou em quarentena:** o vencido é bloqueado pela rotina e pelo `stock_post`; a quarentena e
  os bloqueios de temperatura só voltam ao uso pela avaliação; lote vencido ou em recolhimento nunca é liberado.
- **Reserva não é saída:** o bloqueio libera a reserva e a agenda tenta outro lote; o físico só sai pela perda ou pela
  aplicação.
- **Sem descarte automático:** o vencido fica "Aguardando descarte" até a perda e o registro do destino.
- **O sistema não avalia a dose:** a tela nunca sugere liberar nem pré-marca a decisão; a liberação pede a confirmação
  "A liberação é uma decisão técnica sua, registrada com a sua justificativa. O sistema não avalia a dose."
- **Sem indicador fictício nem integração simulada:** "registro manual" e a última medição; sem sensor, sem "tempo
  real"; o aviso aos pacientes é da equipe.
- **Dados pessoais:** as pessoas só aparecem para quem tem a permissão, com auditoria; nada de paciente em URL, log ou
  storage; os arquivos saem como anexo.
- **Registros preservados:** a migração é aditiva; os descartes e as avaliações não se apagam; o cancelamento guarda o
  registro.

## 20. Conciliação antes e depois da migração

**Onde:** no banco que o E2E de ponta a ponta completo deixou em 11/12 (`sl_integ_estoque_test`, dados sintéticos de
recebimentos, aplicações, transferências, perdas, inventários, vendas e das etapas 2 a 4).

**O que a etapa 4 gravou ali:** 1 quarentena, 1 avaliação técnica (o descarte de 3 doses), 1 descarte com 1 perda e
2 arquivos (o laudo e o manifesto). Nenhuma ocorrência de equipamento nem lote em equipamento (cobertos pelos testes
da API e pelo E2E com a API fictícia). Nenhum pedido de perda com os motivos novos, então o CHECK antigo ainda cabe.

**Como:** numa transação desfeita no fim (o banco não mudou):
1. a fotografia com a migração;
2. a migração desfeita (as sete tabelas novas, as funções de guarda do descarte, as colunas novas e o CHECK dos
   motivos), e a fotografia "antes";
3. a migração aplicada de novo pelo próprio arquivo, e a fotografia "depois".

| Fase | Redes | Unidades | Saldos | Físico | Reservado | Bloqueado | Movimentos | Divergências | Inválidos | Bloqueios (abertos) | Doses em bloqueio | Pedidos de perda |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Com a migração | 1 | 5 | 6 | 46 | 1 | 2 | 27 | 0 | 0 | 4 (1) | 2 | 1 |
| Antes | 1 | 5 | 6 | 46 | 1 | 2 | 27 | 0 | 0 | 4 (1) | 2 | 1 |
| Depois | 1 | 5 | 6 | 46 | 1 | 2 | 27 | 0 | 0 | 4 (1) | 2 | 1 |

**Resultado:**
- **Unidade a unidade:** não há diferença entre as três fases, nos saldos, no razão, nos bloqueios, nos equipamentos,
  nas leituras e nos pedidos de perda.
- **Saldo e razão:** nas 5 unidades, o saldo é igual à soma do razão, no físico, no reservado e no bloqueado.
- **Bloqueios:** nas 5 unidades, o bloqueado é igual à soma dos bloqueios abertos.
- **Rotina do vencido:** a primeira passada não bloquearia nada neste banco (nenhum lote vencido com doses livres ou
  reservadas). Em produção, a conta é a mesma; o script mostra antes quantas doses ela bloqueará, e só o bloqueado
  muda.
