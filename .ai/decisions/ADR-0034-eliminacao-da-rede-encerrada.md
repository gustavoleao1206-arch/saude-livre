# ADR-0034 — Encerramento e eliminação dos dados da rede (M15a, passos 2 e 3 do encerramento)

- **Status:** quarta versão, na branch `feature/claude-m15-eliminacao-da-rede`, **sem junção nem publicação** (02/12/2026). Corrige os 19 achados da terceira revisão independente (`.ai/reports/ADR-0034-revisao-3.md`), achado por achado em `.ai/reports/ADR-0034-correcoes-4.md`. Antes da junção: uma revisão independente desta versão.
- **Decisão do proprietário que este ADR implementa:** M15-6 A, de 01/12/2026. Eliminar os dados 30 dias depois da confirmação do recebimento da exportação.
- **Contexto:**
  - A análise do M15 (3.1) divide o encerramento da rede em três passos:
    1. a exportação completa para o administrador (ADR-0027);
    2. o fim do uso da rede (a suspensão do ADR-0026);
    3. a eliminação dos dados depois do prazo.
  - A rede é a controladora dos dados e guarda os registros de vacinação: ela recebe a exportação antes. Os 30 dias dão tempo de pedir de novo e seguem a minimização da LGPD.
  - Eliminar é irreversível. **Um dado que não está no arquivo entregue não pode sumir.**
- **O que as revisões mostraram:**
  - **Primeira versão.** Conferia só a auditoria na hora de eliminar: as gravações sem auditoria passavam.
  - **Segunda versão.** Refazia a impressão digital 30 dias depois: recusava para sempre depois de qualquer deploy e tinha furos.
  - **Terceira versão (o lacre).** O congelamento começava só na suspensão, mas o retrato era tirado com a rede ativa: as rotinas gravavam nesse meio-tempo, e o processo não convergia. As filas liam a lista de redes uma vez por rodada. O webhook passou a descartar o SAIR de qualquer rede suspensa. A eliminação travava em ACCESS EXCLUSIVE todas as tabelas de todas as redes, com DDL.

## Decisão

### 1. O estado "encerrando": a rede para de receber dado novo ANTES do retrato

`platform tenant-close --slug <rede> --start` grava `tenants.closing_started_at` e derruba as sessões. O UPDATE da linha da rede espera as transações das rotinas em curso: elas travam a linha com `FOR SHARE`. Daí em diante:

- **Rotinas e filas:** `job_tenant_ids()` e a conferência em cada transação (`tenantStillActive`, a correção do ADR-0026 que o `develop` já tinha para a suspensão) pulam a rede em encerramento. Isso vale para a agenda, as filas fiscal, da RNDS e de mensagens, as despesas fixas, as conferências e a importação de planilhas. A rede some da lista da rodada e também da rodada que já tinha lido a lista.
- **Webhook do WhatsApp:** decidido pelo encerramento, e não pela suspensão.
  - A rede **suspensa** continua recebendo tudo, inclusive o SAIR digitado. A resposta e a oposição são fatos de mensagens já enviadas, e o WhatsApp não reenvia.
  - A rede **em encerramento ou lacrada** não recebe nas tabelas da agenda. O que chega (a situação e a resposta) fica em `held_message_events`, fora das tabelas conferidas.
  - Na reativação, a fila de mensagens aplica o guardado, na ordem e pelo mesmo caminho do webhook, antes de enviar qualquer coisa. Um SAIR guardado vale antes do primeiro envio.
  - Na rede em eliminação ou eliminada, o que chega é ignorado.
- **Telas:** o login continua, mas só as rotas `@AllowWhileClosing` respondem: autenticação, o próprio perfil e a exportação. As demais recusam com `access.forbidden`, com a explicação no `detail`.
- **Link .ics:** não serve a agenda.
- **Comandos da plataforma** (`liveTenantBySlug`): só a exportação, o lacre e a reativação, que cancela o encerramento. O seed de permissões pula a rede (e a reativação concede o que entrou nesse tempo). O `admin:recover` só redefine a senha e o MFA. As cargas de vacinas e de pacientes recusam.
- **Rede suspensa que vai encerrar** (M15-5 A): o começo a deixa ativa só para baixar e confirmar.

### 2. A exportação final e a impressão digital

- `platform tenant-export` na rede em encerramento gera a **exportação final**. Ela só sai:
  - 5 minutos depois do começo, para as transações da API em curso terminarem (a mais longa dura 120 s);
  - sem envio externo em andamento: NFS-e ou registro da RNDS "em processamento", ou mensagem com tentativa sem resultado, nos últimos 10 minutos. O resultado deles ainda seria gravado.
- No mesmo retrato REPEATABLE READ do arquivo, a exportação grava `tenant_exports.fingerprint`. A exportação comum não tem impressão.
- A impressão (versão 2) guarda, por tabela, as colunas com o tipo, a contagem e um resumo MD5 de memória limitada (256 baldes). Ficam de fora:
  - as tabelas e colunas que não saem no arquivo, menos os "vistos recentemente";
  - `held_message_events` (`UNCHECKED_TABLES`);
  - as colunas do acesso e das tentativas das filas fiscal e da RNDS (`VOLATILE_COLUMNS`);
  - na auditoria, as linhas da janela de 5 minutos, conferidas pelo id e pela lista fechada `ALLOWED_AFTER_EXPORT`: a entrega do arquivo, o acesso de quem baixa, a redefinição de senha por e-mail (ADR-0035) e a recuperação de senha e MFA pela plataforma.
- A situação "em processamento" das duas filas entra no resumo como "na fila" (`NORMALIZED_COLUMNS`). A situação final continua conferida.
- O `sl_app` não tem SELECT na coluna da impressão: o banco garante que a API não a carrega.

### 3. O lacre: `platform tenant-close --slug <rede>`

1. Sem a exportação final entregue (tirada durante o encerramento em curso), ou com uma exportação pedida ou pronta, **espera** (saída 3) e diz o passo que falta.
2. Numa transação REPEATABLE READ:
   - trava a linha da rede (`FOR NO KEY UPDATE NOWAIT`);
   - confere tudo de novo, inclusive o envio externo em andamento;
   - compara a impressão com o banco.
3. **Mudou** (saída 4): nada é gravado. A rede continua em encerramento, e basta outra exportação final: o processo converge, porque nada grava dado novo da rede nesse tempo.
4. **Bateu** (saída 0): na mesma transação, a rede é suspensa e lacrada (`closed_at`, `closing_export_id`), as sessões caem e `tenant.closed` grava as contagens por tabela (só números).
5. **Prazos** (`db-limits.ts`):
   - `statement_timeout` antes de cada consulta, com o que falta dos 60 minutos;
   - `transaction_timeout` (PostgreSQL 17+) como teto rígido;
   - `idle_in_transaction_session_timeout` e `client_connection_check_interval`;
   - o P2028 do Prisma tratado como prazo vencido.
6. **Reativação** (`tenant-reactivate`): desfaz o lacre ou cancela o encerramento. Para encerrar de novo, tudo recomeça: o lacre só aceita a exportação tirada durante o encerramento em curso, e o prazo de 30 dias conta da nova confirmação.

### 4. A eliminação: `platform tenant-purge --slug <rede> [--confirm <rede>]`

**Sem `--confirm`, só confere.** Registra `tenant.purge_checked`. As condições são:
- a rede está lacrada e suspensa;
- a exportação lacrada é a última entregue, e nenhuma está em andamento;
- já passaram 30 dias da confirmação (`PURGE_DAYS_AFTER_DELIVERY`);
- **nenhuma ação na auditoria depois do lacre**, com ator ou sem, fora do que a rede suspensa gera: o login recusado e o bloqueio por tentativas (`ALLOWED_AFTER_CLOSE`);
- **as contagens por tabela** iguais às do lacre, menos as tabelas que não saem no arquivo, a auditoria e o guardado. Isso pega a gravação sem auditoria;
- **a estrutura** (`purgeStructureProblems`):
  - toda tabela com `tenant_id` está na lista `PURGE_STEPS`, uma vez, e a lista segue a ordem das chaves estrangeiras;
  - toda tabela tem as políticas da eliminação;
  - todo gatilho que barra DELETE tem a exceção dela;
  - nenhuma tabela de fora da rede, de qualquer schema, aponta para uma tabela da rede.

**Sem DDL.** A migração deixa no banco, de uma vez:
- `tenant_purge_target()`: a rede que a sessão pode apagar. Exige `app.purge_tenant_id`, o papel dono como `session_user` e `current_user`, e a rede lacrada, suspensa e com a eliminação começada;
- as políticas `tenant_purge_read` e `tenant_purge_delete`, só para o dono, em toda tabela de rede;
- em cada gatilho que barra DELETE, o DELETE separado num gatilho próprio (`<nome>_on_delete`, a mesma função) com `WHEN (OLD.tenant_id IS DISTINCT FROM tenant_purge_target())`. Os outros eventos ficam como estavam.

A eliminação roda **sem `app.tenant_id`**: o `tenant_isolation` não deixa nada, só as políticas da eliminação. O DELETE pega ROW EXCLUSIVE e mexe só nas linhas da rede. Não há LOCK TABLE, DISABLE TRIGGER, NO FORCE RLS nem índice temporário: **as outras redes continuam lendo e gravando**, e o autovacuum não atrapalha.

**Com `--confirm` e o identificador repetido, em etapas e sem volta:**
1. Confere sem travar nada: a recusa não para nada.
2. **Começo:** com a linha da rede travada, confere tudo de novo e grava `purge_started_at` e `tenant.purge_started`. Daí em diante a rede não volta: o banco recusa a reativação (`tenants_purge_check`), e os comandos também.
3. **Etapas** (`PURGE_STEPS`, das tabelas de baixo para as de cima): uma transação curta por etapa, cada uma com prazo. Os dois ciclos de chaves estrangeiras saem num só comando.
   - **A conferência das chaves estrangeiras usa índice.** Ao apagar uma linha de cima, ela procura na tabela de baixo, de todas as redes, quem aponta para a linha. Sem índice na coluna, leria a tabela inteira para cada linha apagada: o ensaio mostrou o tempo crescendo com o quadrado do volume.
   - Por isso a migração cria índices fixos, quase todos parciais, em toda chave que aponta para uma tabela que cresce com o uso, e nas chaves de dentro dos ciclos. As de catálogo (`SMALL_PARENT_TABLES`: usuários, unidades, vacinas…) têm poucas linhas por rede e ficam sem.
   - Depois de cada etapa que apagou 1.000 linhas ou mais, um `VACUUM (SKIP_LOCKED)` da tabela tira dos índices as linhas apagadas, sem travar ninguém.
4. **Fim:** numa transação, varre de novo todas as tabelas (uma linha que entrou depois da etapa dela, como um login recusado), confere que não sobrou nada e grava `purged_at` e `tenant.purged`, só com números.
5. **Retomada:** se algo para no meio (prazo, conexão, falha), o que foi apagado fica apagado. O mesmo comando continua de onde parou, conferindo só a estrutura: as contagens já mudaram, e as condições valeram no começo.

### 5. A vez entre o deploy e as operações longas (`deploy-gate`)

- A exportação, o lacre e a eliminação seguram a trava consultiva **compartilhada** da plataforma durante o comando, numa conexão própria. Elas recusam começar enquanto um deploy aplica migrações.
- O `start.sh` roda `prisma migrate deploy` pelo `deploy-gate.ts`, que pega a trava **exclusiva**. Ele espera as operações em curso terminarem, até 30 minutos, ou sai com 75 sem tocar no banco: o container não sobe e a versão anterior continua no ar.
- Isso evita a migração presa atrás de uma operação longa. Ela pararia as leituras das outras redes na fila da trava e, depois dos 15 s do `lock_timeout`, ficaria marcada como falha (P3009), travando os deploys seguintes.

### 6. O que fica

- A linha da rede em `tenants`, como registro, suspensa para sempre. O identificador não é reaproveitado.
- A auditoria da plataforma.
- Os HMACs das tentativas de login, que vencem pela limpeza de sempre.
- As cópias de segurança feitas antes, até vencerem.

## Consequências

- **Migração:** `20261202110000_m15_encerramento_e_eliminacao`. Ela substitui as três da branch em revisão, que nunca foram publicadas. Traz:
  - as colunas e as restrições da rede;
  - as ações da auditoria da plataforma;
  - `job_tenant_ids()`;
  - a impressão, com o SELECT do `sl_app` por coluna;
  - `held_message_events`;
  - a função, as políticas e os gatilhos da eliminação;
  - os índices das chaves estrangeiras para as tabelas grandes e dos dois ciclos (58, quase todos parciais).
- **Regra para o que vier:**
  - toda tabela nova com `tenant_id` entra em `PURGE_STEPS`, ganha as duas políticas da eliminação e, se tiver gatilho que barra DELETE, o `<nome>_on_delete` com a exceção;
  - toda chave estrangeira nova para uma tabela da rede fora de `SMALL_PARENT_TABLES` tem índice na coluna;
  - nenhuma migração ou seed com carga por rede grava em rede em encerramento, lacrada ou eliminada.

  Os testes falham se a regra quebrar.
- **Contratos e web:** sem contrato novo. A rede em encerramento recebe `access.forbidden` nas telas, com a explicação no `detail`. Um aviso próprio na tela é tarefa futura do Codex.
- **Testes:**
  - `test/platform/tenant-purge.e2e.test.ts`: a lista e a estrutura; o começo; o lacre (mudou, converge, a exportação antiga não serve, o envio em andamento); a impressão; o seed; a recuperação; as recusas da eliminação; a interrupção e a retomada; a garantia do banco; a rede eliminada.
  - `test/platform/tenant-closing.e2e.test.ts`, com a aplicação de verdade: o SAIR digitado na rede suspensa; as rotinas, as filas, o webhook e as telas na rede em encerramento; a exportação final, o lacre e a volta do guardado na reativação; a recuperação.
  - `test/platform/tenant-purge-ensaio.e2e.test.ts`: o ensaio numa rede sintética grande (o tamanho vem de `SL_ENSAIO_PESSOAS`). Com 100 mil pessoas por rede (1,1 milhão de linhas), a eliminação levou 26 s e o lacre 5,4 s (`.ai/reports/ADR-0034-correcoes-4.md`).
  - `test/platform/tenant-export.e2e.test.ts`: a exportação final real, com a impressão.
- **Ainda em aberto:**
  - **Ensaio na cópia da maior rede de verdade**, restaurada fora da produção, antes do primeiro uso: o ensaio sintético mede a escala, mas não a forma dos dados reais.
  - **Fila fiscal sem limite de tentativas.** A NFS-e presa não atrapalha mais o lacre, porque a reserva conta como "na fila". Mas continua sendo tentada para sempre numa rede ativa.
