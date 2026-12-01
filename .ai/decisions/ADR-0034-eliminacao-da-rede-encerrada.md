# ADR-0034 — Encerramento lacrado e eliminação dos dados da rede (M15a, passos 2 e 3 do encerramento)

- **Status:** EM REVISÃO, não juntado (01/12/2026). A terceira revisão independente confirmou 19 achados, que estão em `.ai/reports/ADR-0034-revisao-3.md`. Antes do primeiro uso faltam:
  - o estado "encerrando";
  - a conferência da rede em cada transação das filas;
  - o webhook pelo lacre, sem descartar o SAIR de rede só suspensa;
  - a eliminação sem DDL.

  A produção tem dados reais desde 01/12/2026, e nada disto foi publicado.
- **Decisão do proprietário que este ADR implementa:** M15-6 A, de 01/12/2026. Eliminar os dados 30 dias depois da confirmação do recebimento da exportação.
- **Contexto:**
  - A análise do M15 (3.1) divide o encerramento da rede em três passos:
    1. a exportação completa para o administrador, criada no ADR-0027;
    2. a suspensão, criada no ADR-0026;
    3. a eliminação dos dados depois do prazo.
  - A rede é a controladora dos dados e guarda os registros de vacinação. Por isso ela recebe a exportação antes. Os 30 dias dão tempo de pedir de novo e seguem a minimização da LGPD.
  - Eliminar é irreversível. **Um dado que não está no arquivo entregue não pode sumir.**
- **O que as revisões mostraram:**
  - **Primeira versão.** Conferia só a auditoria da rede na hora de eliminar. Gravações sem auditoria passavam e seriam apagadas: a rotina da agenda, a fila de mensagens, o webhook do WhatsApp e o XML da NFS-e buscado na Sefin.
  - **Segunda versão.** Refazia na eliminação, 30 dias depois, a impressão digital da exportação. Ficava frágil de dois jeitos:
    - recusava para sempre: qualquer deploy com migração, o seed de permissões ou a recuperação do administrador mexiam no banco nesse meio-tempo;
    - tinha furos: a coluna criada depois do arquivo, a conferência que estoura o tempo numa rede grande e a memória do resumo.

## Decisão

### 1. A impressão digital da exportação

- A exportação grava `tenant_exports.fingerprint` no mesmo retrato REPEATABLE READ do arquivo.
- Para cada tabela da rede, a impressão guarda:
  - as colunas, com o tipo;
  - a contagem de linhas;
  - um resumo MD5 das linhas, de memória limitada. O MD5 de cada linha vai para um de 256 baldes, pelos dois primeiros dígitos, e o resumo final é o MD5 dos baldes em ordem.
- O texto das linhas usa formatos fixos de data, hora, número e binário.
- A impressão guarda só nomes, contagens e resumos, sem dado da rede. A API não a carrega.
- Ficam fora do resumo:
  - as tabelas e colunas que não saem no arquivo, menos os "vistos recentemente", que entram só na conferência;
  - as colunas de `users` que mudam com o acesso: último login, troca de senha e bloqueios;
  - as tentativas da fila fiscal;
  - a linha da rede em `tenants`.
- **Auditoria:**
  - o resumo cobre as linhas de antes de 5 minutos antes do retrato, e os ids da janela vão na impressão;
  - depois disso, uma linha nova só passa se for da entrega do arquivo, da entrada e saída de quem confirma ou da recuperação do acesso dele (`ALLOWED_AFTER_EXPORT`, lista fechada);
  - uma consulta também recusa, porque o registro dela não está no arquivo.

### 2. O lacre do encerramento: `platform tenant-close --slug <rede>`

1. **Exige** a última exportação entregue, com impressão, e nenhuma pedida ou pronta.
2. **Rede ativa:** o comando a suspende e manda rodar de novo em 5 minutos. A transação mais longa da API dura 120 s, e as gravações em curso precisam terminar.
3. **Rede suspensa há pelo menos 5 minutos:** numa transação REPEATABLE READ, com prazo, o comando:
   - trava a linha da rede (`FOR NO KEY UPDATE NOWAIT`);
   - confere tudo de novo;
   - compara a impressão com o banco.
4. **Estrutura estrita:** coluna nova, sumida, renomeada ou com outro tipo recusa. O mesmo vale para uma tabela nova com linha da rede.
5. **Nada mudou:** o comando grava o lacre em `tenants.closed_at` e `closing_export_id` e registra `tenant.closed` na auditoria da plataforma.
6. **Algo mudou:** o comando não lacra e mostra as tabelas e as ações que mudaram. A rede continua suspensa e precisa de uma exportação nova.

A comparação roda uma vez só, logo depois da entrega, quando o banco ainda tem a estrutura do arquivo.

**Depois do lacre, a rede não grava mais nada:**
- o login é recusado;
- as sessões já caíram;
- as rotinas param (`job_tenant_ids`);
- o link `.ics` e o webhook do WhatsApp ignoram a rede suspensa. Por causa do webhook, nesta revisão as duas funções de busca da mensagem passam a exigir a rede ativa;
- os comandos da plataforma recusam a rede encerrada (`liveTenantBySlug`). Só ficam a reativação e a eliminação.

**A reativação desfaz o lacre.** Isso cobre a M15-5 A, a entrega a uma rede suspensa. Para encerrar de novo, a rede precisa de uma exportação nova, e o prazo conta da nova confirmação. A restrição `tenants_closed_check` garante isso no banco.

### 3. A eliminação: `platform tenant-purge --slug <rede> [--confirm <rede>]`

**Sem `--confirm`, só confere.** A conferência registra `tenant.purge_checked`. As condições são:
- a rede está suspensa e com o lacre;
- a exportação lacrada é a última entregue, e nenhuma outra está em andamento;
- já passaram 30 dias da confirmação do recebimento (`PURGE_DAYS_AFTER_DELIVERY`);
- **nenhuma ação de pessoa da rede depois do lacre** (auditoria com `actor_user_id`). Isso não deveria acontecer, então é a defesa de reserva.

A eliminação **não** refaz a impressão. Não depende de que nenhum deploy mexa no banco por 30 dias.

**Com `--confirm` e o identificador repetido:**
1. Confere sem travar nada. A recusa não para o sistema.
2. Trava a linha da rede e todas as tabelas da rede **sem esperar** (`NOWAIT`). Se alguma está em uso, desiste na hora e tenta de novo numa transação nova: 20 vezes, com 3 s de pausa. O sistema nunca fica parado à espera de ninguém.
   - A lista vem do catálogo: toda tabela com `tenant_id`, menos `platform_events`.
3. Com as travas, confere tudo de novo. Também recusa se uma tabela de fora da rede, de qualquer schema, apontar para uma tabela da rede. A exclusão a apagaria ou alteraria sem ela estar no arquivo.
4. Só nesta transação:
   - desliga o RLS forçado e os gatilhos de usuário, inclusive os de "só inclusão";
   - cria índices temporários para as chaves estrangeiras sem índice, só quando a conferência linha a linha seria cara: linhas da rede na tabela de cima × tabela de baixo acima de 5 milhões.
5. Apaga as linhas da rede **num só comando**, um `DELETE` por tabela em CTEs. As referências cruzadas com `RESTRICT`, como os ciclos, são conferidas no fim do comando. Depois confere que não sobrou nada.
6. Apaga os índices temporários e religa exatamente os mesmos gatilhos e o RLS forçado. Confere o estado.
7. Grava `purged_at` e `tenant.purged` só com números.

**Prazos:**
- cada passo pesado recebe o que falta dos 60 minutos (`statement_timeout`);
- `idle_in_transaction_session_timeout` e `client_connection_check_interval` desfazem tudo e soltam as travas se o comando morrer ou a conexão cair.

Qualquer falha desfaz tudo. O PostgreSQL desfaz o DDL junto com o resto.

**Durante a eliminação, as gravações das outras redes nas tabelas travadas esperam o fim.** Por isso o comando roda fora do horário de atendimento, depois de um `pg_dump`.

### 4. O que fica

- A linha da rede em `tenants`, como registro, suspensa para sempre (`tenants_purged_check`). O identificador não é reaproveitado.
- A auditoria da plataforma.
- Os HMACs das tentativas de login, que vencem pela limpeza de sempre.
- As cópias de segurança feitas antes, até vencerem.

## Consequências

- **Migrações:**
  - `20261201140000`: `purged_at` e as ações da auditoria da plataforma;
  - `20261201150000`: `tenant_exports.fingerprint`;
  - `20261201160000`: o lacre (`closed_at` e `closing_export_id`, com a restrição), a ação `tenant.closed` e as funções do webhook, que passam a exigir a rede ativa.
- **A exportação fica mais longa:** ela lê cada tabela de novo, no mesmo retrato, para o resumo.
- **Contratos e web:** nada novo. Não há contrato novo, rota nova nem tela nova.
- **Testes:**
  - `test/platform/tenant-purge.e2e.test.ts` usa duas redes com linha em toda tabela (`test/support/full-tenant.ts`) e quatro redes pequenas. Ele cobre:
    - o lacre: espera, aceita a entrega e o acesso e recusa a gravação sem auditoria, a consulta, a auditoria fora de hora, a tabela nova e a coluna nova;
    - a reativação, que desfaz o lacre;
    - o webhook, que ignora a rede suspensa;
    - as recusas da eliminação;
    - a reconferência com as travas;
    - a tabela em uso;
    - a falha no meio;
    - a eliminação completa, sem tocar na outra rede;
    - a rede eliminada, que não volta;
    - a lista das tabelas sem `tenant_id`, que exige classificação para uma tabela nova.
  - `test/platform/tenant-export.e2e.test.ts` cobre a exportação real com a impressão.
- **Ainda em aberto:**
  - **Ensaio.** Medir o tempo do lacre e da eliminação numa cópia restaurada da maior rede, nunca no banco real, antes do primeiro uso.
  - **Fila fiscal.** A fila não tem limite de tentativas. Uma NFS-e presa só não atrapalha o lacre porque as tentativas ficam fora do resumo.
