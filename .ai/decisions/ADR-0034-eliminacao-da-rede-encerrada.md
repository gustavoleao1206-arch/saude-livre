# ADR-0034 — Encerramento e eliminação dos dados da rede (M15a, passos 2 e 3 do encerramento)

- **Status:** sexta versão, na branch `feature/claude-m15-eliminacao-da-rede`, **sem junção nem publicação** (03/12/2026). Corrige os achados da quinta revisão independente (`.ai/reports/ADR-0034-revisao-5.md`), achado por achado em `.ai/reports/ADR-0034-correcoes-6.md`, e os da revisão final desta versão (parecer "pode ir para a produção", sem nada alto), em `.ai/reports/ADR-0034-correcoes-7.md`. As anteriores: a quarta revisão em `ADR-0034-revisao-4.md` e `ADR-0034-correcoes-5.md`; a terceira em `ADR-0034-revisao-3.md` e `ADR-0034-correcoes-4.md`. Antes da junção: uma revisão independente desta versão.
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
  - **Quarta versão (o encerramento e a eliminação sem DDL).** O login numa rede ativa gravava a senha conferida na rede lacrada com o mesmo e-mail, e a eliminação nunca chegava. O lacre segurava a linha da rede durante toda a comparação. Um acesso permitido durante o lacre o fazia falhar ou bloqueava a eliminação. A migração criava 58 índices numa transação só. O SAIR guardado depois do retrato sumia com a eliminação.
  - **Quinta versão (a marca do lacre, o adendo).** A impressão conferida no começo da eliminação usava as listas do código do dia da eliminação: um deploy comum depois do lacre fazia a eliminação recusar para sempre, e a conferência sem `--confirm` dizia o contrário. Desfazer o lacre de uma rede que estava suspensa a deixava operando. Um SAIR chegado durante o começo da eliminação era apagado sem ir para o adendo. Um índice inválido passava em silêncio, a migração principal pegava as travas aos poucos, e o tempo do deploy não estava medido.

## Decisão

### 1. O estado "encerrando": a rede para de receber dado novo ANTES do retrato

`platform tenant-close --slug <rede> --start` grava `tenants.closing_started_at` e derruba as sessões. O UPDATE da linha da rede espera as transações das rotinas em curso: elas travam a linha com `FOR SHARE`. Daí em diante:

- **Rotinas e filas:** `job_tenant_ids()` e a conferência em cada transação (`tenantStillActive`, a correção do ADR-0026 que o `develop` já tinha para a suspensão) pulam a rede em encerramento. Isso vale para a agenda, as filas fiscal, da RNDS e de mensagens, as despesas fixas, as conferências e a importação de planilhas. A rede some da lista da rodada e também da rodada que já tinha lido a lista.
- **Webhook do WhatsApp:** decidido pelo encerramento, e não pela suspensão. Ele lê a fase primeiro sem trava: a rede em encerramento (ou lacrando) guarda sem travar nada, e a em eliminação ignora. Na que opera e na LACRADA, trava a linha da rede com `FOR SHARE`, esperando no máximo 2 s (o prazo vale só para essa trava), e relê a fase: o começo da eliminação, que trava a linha, nunca convive com um SAIR sendo guardado. Sem a trava a tempo, só aquele evento fica para depois: os outros do lote (de outras redes) são processados, e a resposta de erro no fim faz o WhatsApp reenviar o lote (reaplicar é seguro: o que já entrou fica uma vez). O custo é um `FOR SHARE` por evento, que só disputa com o UPDATE da linha da rede.
  - A rede **suspensa** continua recebendo tudo, inclusive o SAIR digitado. A resposta e a oposição são fatos de mensagens já enviadas, e o WhatsApp não reenvia.
  - A rede **em encerramento ou lacrada** não recebe nas tabelas da agenda. O que chega (a situação e a resposta) fica em `held_message_events`, fora das tabelas conferidas.
  - Na reativação, a fila de mensagens aplica o guardado, na ordem e pelo mesmo caminho do webhook, antes de reservar qualquer envio, fora da reserva e um evento por transação. O que falha fica com a tentativa contada e o código do erro, e a rodada segue (cada rede isolada). A situação e as respostas de confirmar e remarcar param depois de 5 tentativas; a oposição é tentada em toda rodada, e nada sai para a rede antes dela.
  - A resposta do WhatsApp é única por rede (o envio continua único no sistema todo): o SAIR digitado que bate nos envios de duas redes entra nas duas.
  - Na rede em eliminação ou eliminada, o que chega é ignorado, e a auditoria da plataforma guarda só a contagem por tipo (`tenant.webhook_ignored`, sem dado pessoal), por uma função do dono que só grava para a rede com a eliminação começada.
- **Telas:** o login continua **só para quem tem `admin.data.export`** (quem baixa e confirma a exportação final), e só as rotas `@AllowWhileClosing` respondem: autenticação, o próprio perfil e a exportação. As demais recusam com `access.forbidden`, com a explicação no `detail`. O guard recusa antes de gravar qualquer coisa (o toque da sessão, o rebaixamento do MFA). Um teste mantém a lista fechada das 23 rotas abertas, de qualquer método (o GET do download grava).
- **O login e a redefinição esperam a trava da linha da rede** (`FOR SHARE`) na transação que grava: um comando da plataforma que trava a linha (o começo do encerramento, a marca do lacre, a reativação) faz o login esperar o fim dele, que é curto. É o preço de a fase ser lida onde se grava.
- **Login com o mesmo e-mail em várias redes** (M15b): a escolha só oferece a rede que pode receber a conta; sobrando uma, a pessoa entra direto nela, sem gravar nada nas outras.
- **Redefinição de senha por e-mail:** só para quem tem `admin.data.export`, conferido na transação que grava.
- **Link .ics:** não serve a agenda.
- **Comandos da plataforma** (`liveTenantBySlug`): só a exportação, o lacre e a reativação, que cancela o encerramento. O seed de permissões pula a rede (e a reativação, com a trava do seed, concede o que entrou nesse tempo, com 10 minutos de folga). O `admin:recover` só redefine a senha e o MFA. As cargas de vacinas e de pacientes recusam, e conferem de novo depois da confirmação no terminal (a de vacinas, com a linha travada na transação que grava; a de pacientes, antes de cada linha).
- **Rede suspensa que vai encerrar** (M15-5 A): o começo a deixa ativa só para baixar e confirmar, e guarda a suspensão anterior: cancelar o encerramento a devolve suspensa.
- **Uma trava por rede** (`acquireTenantLock`) nos comandos que mudam o encerramento (o começo, o lacre, a reabertura, a eliminação, a reativação, o adendo): dois operadores não rodam dois deles na mesma rede. Os UPDATE são condicionados ao estado lido, e os eventos da plataforma vão na mesma transação. O começo pede o identificador repetido (`--start --confirm <rede>`), como a eliminação.

### 2. A exportação final e a impressão digital

- `platform tenant-export` na rede em encerramento gera a **exportação final**. Ela só sai:
  - 5 minutos depois do começo, para as transações da API em curso terminarem (a mais longa dura 120 s);
  - sem envio externo em andamento: NFS-e ou registro da RNDS "em processamento", **de qualquer idade**, ou mensagem com tentativa sem resultado nos últimos 10 minutos. O resultado deles ainda seria gravado. O envio preso não termina sozinho: a mensagem orienta cancelar o encerramento para a fila resolver.
- No mesmo retrato REPEATABLE READ do arquivo, a exportação grava `tenant_exports.fingerprint`. A exportação comum não tem impressão.
- **A impressão grava as listas do dia (versão 3)** (e a contagem das linhas depois do lacre também usa a lista gravada das tabelas fora da conferência): as colunas com o tipo, as expressões do resumo, as tabelas que ficaram fora da conferência, as ações aceitas depois do arquivo e as oposições guardadas que estavam no retrato (estão no arquivo, como linhas de `held_message_events.csv`; o adendo as marca assim).
- **O LEIA-ME da exportação explica `held_message_events.csv`**: o que o WhatsApp mandou desde o começo do encerramento, com o `opt_out` como oposição (SAIR) a registrar no sistema que a rede usar depois.
- A impressão (versão 2) guarda, por tabela, as colunas com o tipo, a contagem e um resumo MD5 de memória limitada (256 baldes). Ficam de fora:
  - as tabelas e colunas que não saem no arquivo, menos os "vistos recentemente";
  - `held_message_events` (`UNCHECKED_TABLES`);
  - as colunas do acesso e das tentativas das filas fiscal e da RNDS (`VOLATILE_COLUMNS`);
  - na auditoria, as linhas da janela de 5 minutos, conferidas pelo id e pela lista fechada `ALLOWED_AFTER_EXPORT`: a entrega do arquivo, o acesso de quem baixa, a redefinição de senha por e-mail (ADR-0035) e a recuperação de senha e MFA pela plataforma.
- A situação "em processamento" das duas filas entra no resumo como "na fila" (`NORMALIZED_COLUMNS`). A situação final continua conferida.
- O `sl_app` não lê nem grava a coluna da impressão (privilégio por coluna): só a plataforma a escreve, e só ela a usa.
- **Duas conferências.** O lacre, minutos depois da entrega, é estrito na estrutura (coluna nova, sumida ou de outro tipo recusa). A eliminação, dias depois e com deploys no meio, refaz o resumo só com o que a impressão gravou, sem as listas do código de hoje: cada coluna precisa existir, e o tipo pode ter sido alargado (o resumo é do texto da coluna). Coluna nova não entra. Tabela ou coluna sumida, ou tabela nova com linha da rede, recusam.

### 3. O lacre: `platform tenant-close --slug <rede>`

1. Sem a exportação final entregue (tirada durante o encerramento em curso), ou com uma exportação pedida ou pronta, **espera** (saída 3) e diz o passo que falta.
2. **A marca de "lacrando"** (`tenants.sealing_started_at`), numa transação curta READ COMMITTED, com no máximo 5 s de espera pela linha: o UPDATE espera as gravações em curso (elas travam a linha com `FOR SHARE`), e as seguintes a enxergam. As sessões caem ali, fora do retrato. Daí em diante, o login não acha as contas da rede, e o guard, a exportação, a redefinição de senha e o `admin:recover` recusam.
3. **A comparação**, numa transação REPEATABLE READ **sem trava nenhuma**: confere tudo de novo, inclusive o envio externo em andamento, e compara a impressão com o banco. Ninguém espera o lacre.
4. **Mudou** (saída 4): nada é gravado, e a marca sai. A rede continua em encerramento, e basta outra exportação final: o processo converge, porque nada grava dado novo da rede nesse tempo.
5. **Bateu** (saída 0): só então a linha da rede, com `FOR NO KEY UPDATE NOWAIT`. Se ela mudou depois do retrato (a reativação, outro comando), o banco recusa (40001) e nada é gravado. Na mesma transação, a rede é suspensa e lacrada: `closed_at` pelo relógio do banco, `closing_export_id` e `purge_eligible_at` (a confirmação mais 30 dias). A suspensão de antes do encerramento continua guardada. `tenant.closed` grava as contagens por tabela e a prova da entrega: as iniciais de quem confirmou, o número de downloads e os ids das auditorias do download e da entrega (só números e ids).
6. **Prazos** (`db-limits.ts`):
   - `statement_timeout` antes de cada consulta, com o que falta dos 60 minutos menos a folga;
   - o prazo do Prisma vence em seguida, com a conexão livre (o P2028 do passo seguinte é tratado como prazo vencido);
   - `transaction_timeout` (PostgreSQL 17+) como teto de reserva, metade da folga depois do prazo do Prisma. Antes dele, o banco derrubava a sessão e o ROLLBACK do Prisma falhava fora de qualquer tratamento;
   - `idle_in_transaction_session_timeout` e `client_connection_check_interval`.
7. **Reabrir o encerramento** (`tenant-close --slug <rede> --reopen`): desfaz o lacre numa transação só e devolve a rede ao encerramento (o login de quem baixa, sem dado novo). É o caminho apontado pelas recusas da eliminação quando algo mudou depois do lacre: o lacre recomeça com uma exportação final nova (a anterior só vale se o banco ainda bater com ela).
8. **Reativação** (`tenant-reactivate`): desfaz o lacre ou cancela o encerramento. A rede que estava suspensa antes do encerramento volta suspensa, com a data e o motivo de antes, nos dois casos. Para encerrar de novo, tudo recomeça: o lacre só aceita a exportação tirada durante o encerramento em curso, e o prazo de 30 dias conta da nova confirmação.

### 4. A eliminação: `platform tenant-purge --slug <rede> [--confirm <rede>]`

**Sem `--confirm`, só confere** (com o prazo longo do começo: a conferência conta e refaz a impressão). Registra `tenant.purge_checked`. As condições são:
- a rede está lacrada e suspensa;
- a exportação lacrada é a última entregue, e nenhuma está em andamento;
- já passaram 30 dias da confirmação (`PURGE_DAYS_AFTER_DELIVERY`);
- **nenhuma ação na auditoria depois do lacre**, com ator ou sem. Só passam as ações do acesso de quem baixou (`ALLOWED_AFTER_EXPORT`, a lista gravada na impressão) até 10 minutos depois de `closed_at` (`CLOSE_GRACE_MINUTES`): um pedido que passou pela porta antes da marca pode terminar logo depois do lacre. Depois do lacre, o login não acha as contas da rede, e nada mais grava;
- **as contagens por tabela** iguais às do lacre, menos as tabelas que não saem no arquivo, a auditoria e o guardado. Isso pega a gravação sem auditoria;
- **a impressão da exportação lacrada refeita contra o banco**, só com o que ela gravou no dia (seção 2), igual na conferência sem `--confirm` e no começo: pega o UPDATE sem auditoria que não muda a contagem e o pedido que passou pela porta antes da marca e gravou depois do retrato do lacre;
- **nenhuma oposição (SAIR) guardada sem entrega.** O SAIR que chegou depois da exportação final está em `held_message_events`, fora do arquivo. Ele vai à rede num adendo (abaixo), e a eliminação exige a confirmação do recebimento. Os outros guardados aparecem por tipo na conferência e somem com a rede;
- **nenhum ciclo de chaves estrangeiras com mais de 10 milhões de eventos na fila de gatilhos** (ele sai num só comando, e cada linha apagada põe na fila, em memória do banco até o fim do comando, um evento por chave que aponta para a tabela dela: cerca de 160 MB);
- **nenhum índice inválido** (um `CREATE INDEX CONCURRENTLY` que falhou);
- **a estrutura** (`purgeStructureProblems`):
  - toda tabela com `tenant_id` está na lista `PURGE_STEPS`, uma vez, e a lista segue a ordem das chaves estrangeiras;
  - toda tabela tem as políticas da eliminação;
  - todo gatilho que barra DELETE tem a exceção dela;
  - nenhuma tabela de fora da rede, de qualquer schema, aponta para uma tabela da rede.

**Sem DDL.** A migração deixa no banco, de uma vez:
- `tenant_purge_target()`: a rede que a sessão pode apagar. Exige `app.purge_tenant_id`, o papel dono como `session_user` e `current_user`, e a rede lacrada, suspensa e com a eliminação começada depois do prazo (`purge_started_at >= purge_eligible_at`, que o banco também exige em `tenants_purge_check`);
- as políticas `tenant_purge_read` e `tenant_purge_delete`, só para o dono, em toda tabela de rede;
- em cada gatilho que barra DELETE, o DELETE separado num gatilho próprio (`<nome>_on_delete`, a mesma função) com `WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)`: ele barra sempre que a linha não é, comprovadamente, da rede em eliminação, inclusive com `tenant_id` nulo. Os outros eventos ficam como estavam.

A eliminação roda **sem `app.tenant_id`**: o `tenant_isolation` não deixa nada, só as políticas da eliminação. O DELETE pega ROW EXCLUSIVE e mexe só nas linhas da rede. Não há LOCK TABLE, DISABLE TRIGGER, NO FORCE RLS nem índice temporário: **as outras redes continuam lendo e gravando**, e o autovacuum não atrapalha.

**Com `--confirm` e o identificador repetido, em etapas e sem volta:**
1. Confere sem travar nada: a recusa não para nada.
2. **Começo, em dois tempos:** primeiro a conferência pesada (as contagens e a impressão) **sem trava**, e ninguém espera por ela; depois a linha da rede travada por pouco tempo (`FOR NO KEY UPDATE`, que não barra as chaves estrangeiras, com no máximo 5 s de espera), o barato conferido de novo (a fase, a exportação de referência, as ações depois do lacre, a estrutura), a recusa se outra execução já começou, as oposições recontadas logo antes do ponto sem volta e `purge_started_at` gravado com UPDATE condicionado (ainda não começada, lacrada, prazo vencido; nada mudou, recusa) e `tenant.purge_started`, com a prova da entrega. Daí em diante a rede não volta: o banco recusa a reativação (`tenants_purge_check`), e os comandos também.
3. **Etapas** (`PURGE_STEPS`, das tabelas de baixo para as de cima), cada uma com prazo, e as travas da plataforma conferidas antes de cada lote (a conexão delas pode ter caído; dentro de um lote, de segundos, a perda não apaga nada errado: o banco limita o DELETE à rede em eliminação). As de uma tabela só apagam em lotes de 20 mil linhas, em ordem de `(tenant_id, id)`, cada lote começando onde o anterior parou e cada um na sua transação; as linhas apontadas por outras da mesma tabela ficam para a passada seguinte, e um `DELETE` da rede inteira na tabela fecha a etapa, por segurança. Os dois ciclos de chaves estrangeiras saem num só comando.
   - **A conferência das chaves estrangeiras usa índice.** Ao apagar uma linha de cima, ela procura na tabela de baixo, de todas as redes, quem aponta para a linha. Sem índice na coluna, leria a tabela inteira para cada linha apagada: o ensaio mostrou o tempo crescendo com o quadrado do volume.
   - Por isso a migração cria índices fixos, quase todos parciais, em toda chave que aponta para uma tabela que cresce com o uso, e nas chaves de dentro dos ciclos. As de catálogo (`SMALL_PARENT_TABLES`: usuários, unidades, vacinas…) têm poucas linhas por rede e ficam sem.
   - Depois de cada etapa que apagou 1.000 linhas ou mais, um `VACUUM (SKIP_LOCKED)` da tabela tira dos índices as linhas apagadas, sem travar ninguém.
4. **Fim:** numa transação, com a linha da rede travada (`FOR UPDATE`: uma gravação nova que aponta para a rede espera), varre de novo todas as tabelas, confere que não sobrou nada e grava `purged_at` e `tenant.purged`, só com números.
5. **Retomada:** se algo para no meio (prazo, conexão, falha), o que foi apagado fica apagado. O mesmo comando continua de onde parou, conferindo só a estrutura: as contagens já mudaram, e as condições valeram no começo.

### 5. O adendo das oposições: `platform tenant-addendum --slug <rede>`

- A oposição às mensagens do serviço (SAIR, LGPD art. 18, §2) que chegou depois da exportação final não está no arquivo entregue e não pode sumir com a eliminação.
- `--output <arquivo.zip>` gera, para a rede lacrada, um ZIP cifrado (AES-256, como a exportação) com TODAS as oposições guardadas desde o começo do encerramento e ainda não entregues num adendo: a pessoa (id e nome), a data, os ids da mensagem e da resposta e se ela também está no arquivo (`tambem_no_arquivo`; lá ela é só uma linha de `held_message_events.csv`, que a rede dificilmente reconhece como oposição), sem telefone (o da ficha pode não ser o que respondeu). O arquivo é gravado antes do registro no banco. A senha aparece uma vez e vai por outro canal; o arquivo sai pelo caminho combinado para a entrega fora do sistema (a rede lacrada não entra). `tenant.addendum_generated` guarda o SHA-256. Gerar de novo antes da entrega substitui o adendo anterior.
- `--delivered <id> --sha256 <o que a rede calculou> --received-by "<nome>"` confere o SHA-256 do arquivo que a rede recebeu e registra a confirmação (`tenant.addendum_delivered`: as iniciais de quem recebeu, quando, o SHA-256). A eliminação exige a confirmação de toda oposição guardada; um SAIR que chega depois pede outro adendo.

### 6. A vez entre o deploy e as operações longas (`deploy-gate`)

- A exportação (`tenant-export`), o encerramento (`tenant-close`: o começo, o lacre, a reabertura) e a eliminação seguram a trava consultiva **compartilhada** da plataforma durante o comando, numa conexão própria (10 s de prazo para conectar, keepalive, a queda dela tratada). Eles recusam começar enquanto um deploy aplica migrações. A reativação e o adendo são transações curtas e não a seguram.
- O `start.sh` roda `prisma migrate deploy` pelo `deploy-gate.ts`, que pega a trava **exclusiva**. Por padrão, não espera (`DEPLOY_GATE_WAIT_MINUTES` = 0): com uma operação em curso, sai com 75 sem tocar no banco, o container não sobe e a versão anterior continua no ar. Se a conexão da trava cair, ele espera as migrações terminarem.
- **As migrações.** A principal é só de metadados e pega, de uma vez no começo, as travas de todas as tabelas que mexe **sem esperar** (`NOWAIT`): se alguma estiver em uso, solta as que pegou e tenta de novo em 100 a 200 ms, até 50 vezes (cerca de 8 s), e só então falha sem ter mudado nada. Como nunca espera com travas na mão, não entra em impasse com a API, que trava `tenants` primeiro em vários pontos. Ela confere que roda numa transação só. Os 58 índices da eliminação e os dois da resposta do WhatsApp ficam em migrações de um comando só, com `CREATE INDEX CONCURRENTLY` sem `IF NOT EXISTS` (a falha aparece na migração do próprio índice), e duas migrações de conferência falham se algum faltar ou estiver inválido (uma antes de apagar o índice único antigo). As 64 levaram 0,2 s num banco local quase vazio, como a produção de hoje; no deploy desta versão, o dono do Coolify aumenta o início do health check (`infra/production/README.md`).
- Isso evita a migração presa atrás de uma operação longa. Ela pararia as leituras das outras redes na fila da trava e, depois dos 15 s do `lock_timeout`, ficaria marcada como falha (P3009), travando os deploys seguintes.
- As outras transações longas (o `pg_dump`, uma importação) não passam pelo gate: o horário do deploy e a conferência do `pg_stat_activity` ficam no procedimento (`infra/production/README.md`).

### 7. O que fica

- A linha da rede em `tenants`, como registro, suspensa para sempre. O identificador não é reaproveitado.
- A auditoria da plataforma, com a prova da entrega da exportação e do adendo.
- Os HMACs das tentativas de login, que vencem pela limpeza de sempre.
- As cópias de segurança feitas antes, até vencerem.

## Consequências

- **Migrações:**
  - `20261202110000_m15_encerramento_e_eliminacao`, só de metadados. Ela substitui as três da branch em revisão, que nunca foram publicadas. Traz:
    - as colunas e as restrições da rede;
    - as ações da auditoria da plataforma;
    - `job_tenant_ids()` e a busca do login sem as redes lacradas;
    - a impressão, com o SELECT do `sl_app` por coluna;
    - `held_message_events`;
    - a função, as políticas e os gatilhos da eliminação.
  - `20261202120001` a `…058_m15_indice_*`: os índices das chaves estrangeiras para as tabelas grandes e dos dois ciclos (58, quase todos parciais), um por arquivo, com `CREATE INDEX CONCURRENTLY` (sem `IF NOT EXISTS`).
  - `…059` e `…060`: a resposta do WhatsApp única por rede (dois índices únicos parciais criados com CONCURRENTLY); `…061` confere que os dois existem e estão válidos; `…062` apaga o índice antigo; `…063` confere todos os índices das migrações anteriores.
  - **Os índices não estão no `schema.prisma`** (o Prisma não descreve índice parcial): um comentário lá avisa que um `prisma migrate dev` que proponha apagá-los está errado.
- **A exportação comum** ganhou `held_message_events.csv` (vazio na rede ativa) e as colunas novas de `tenants`; o `LEIA-ME` e o manifesto listam as tabelas a partir do catálogo.
- **Regra para o que vier:**
  - toda tabela nova com `tenant_id` entra em `PURGE_STEPS`, ganha as duas políticas da eliminação e, se tiver gatilho que barra DELETE, o `<nome>_on_delete` com a exceção;
  - toda chave estrangeira nova para uma tabela da rede fora de `SMALL_PARENT_TABLES` tem índice na coluna, numa migração própria com `CREATE INDEX CONCURRENTLY`;
  - toda rota nova com `@AllowWhileClosing`, de qualquer método, entra na lista fechada do teste, depois de conferido que ela só grava o que o lacre aceita;
  - toda migração de dados depois da do encerramento filtra as redes que operam (o teste das migrações falha antes);
  - uma migração de contração (apagar ou renomear coluna ou tabela de rede) espera não haver rede lacrada à espera da eliminação; se não der, a rede lacrada reabre o encerramento e tira uma exportação final nova (a eliminação dela recusaria pela coluna sumida);
  - uma expressão que sair de `NORMALIZED_COLUMNS` (ou mudar de texto) vai para `RETIRED_EXPRESSIONS` e fica lá para sempre (as impressões antigas a usam);
  - nenhuma migração ou seed com carga por rede grava em rede em encerramento, lacrada ou eliminada.

  Os testes falham se a regra quebrar.
- **Contratos e web:** sem contrato novo. A rede em encerramento recebe `access.forbidden` nas telas, com a explicação no `detail`; a lacrando, `auth.tenant_suspended`. Um aviso próprio na tela é tarefa futura do Codex.
- **Migrações de dados depois desta:** toda migração que grave em tabela de rede filtra as redes que operam (`job_tenant_ids()` ou `closing_started_at IS NULL`) no próprio comando. Uma que mexesse na rede lacrada mudaria dado que está no arquivo entregue, e a eliminação recusaria. Um teste lê as migrações comando por comando (os blocos `$$` e as strings inteiros) e acha o INSERT, o UPDATE, o DELETE, o MERGE, o TRUNCATE e o COPY sem o filtro, e o SQL dinâmico que grava (`test/support/migration-rules.ts`, com a própria conferência testada).
- **Sem `lock_timeout` global no `sl_app`.** Nenhum comando da plataforma segura por muito tempo a linha de uma rede que opera, e o webhook tem prazo próprio. Um `lock_timeout` no papel mudaria todos os módulos (os livros-razão serializam com `FOR UPDATE` em linhas disputadas) e pede análise própria.
- **Testes:**
  - `test/platform/tenant-purge.e2e.test.ts`: a lista e a estrutura (as colunas do `sl_app`, a definição dos gatilhos, os índices válidos); a regra das migrações de dados; a resposta única por rede; a reabertura e a suspensão de antes; o SAIR no começo e a segunda eliminação; a gravação depois do retrato do lacre; a impressão depois de um deploy (coluna nova, tipo alargado, coluna sumida, listas mudadas); o prazo de um DELETE e a trava que cai; o começo; o lacre (mudou, converge, a exportação antiga não serve, o envio em andamento, a prova da entrega); a impressão; o seed; a recuperação; as recusas da eliminação; o adendo; a interrupção e a retomada (o `sl_app`, a função SECURITY DEFINER e o `SET ROLE` não apagam); a impressão no começo da eliminação; as corridas; o prazo vencido e a conexão caída; a garantia do banco; a rede eliminada.
  - `test/platform/tenant-closing.e2e.test.ts`, com a aplicação de verdade: o SAIR digitado na rede suspensa; as rotinas, as filas, o webhook e as telas na rede em encerramento; o login só de quem baixa; a sessão, o login, a exportação e o webhook durante o lacre; a exportação final, o lacre e a volta do guardado na reativação; o guardado que falha (e a lista das redes mostra); o webhook na rede lacrada com a linha travada e na rede em eliminação (só a contagem); as rotas novas do `develop` recusadas no encerramento; a recuperação; a lista fechada das rotas abertas, de qualquer método.
  - `test/isolation/same-email.e2e.test.ts`: a rede em encerramento ou lacrando fora da escolha e sem registro; cancelar o encerramento devolve a suspensão.
  - `test/auth/password-reset.e2e.test.ts`: a redefinição na rede em encerramento e lacrando.
  - `test/platform/platform-lock.e2e.test.ts`: as vezes entre o deploy e as operações, a trava por rede e o banco fora do ar.
  - `test/platform/tenant-purge-ensaio.e2e.test.ts`: o ensaio numa rede sintética grande (o tamanho vem de `SL_ENSAIO_PESSOAS`). Com 100 mil pessoas por rede (1,1 milhão de linhas), a conferência sem `--confirm` levou 5,6 s, o lacre 5,3 s e a eliminação 33 s (`.ai/reports/ADR-0034-correcoes-6.md`).
  - `test/platform/tenant-export.e2e.test.ts`: a exportação final real, com a impressão.
- **Ainda em aberto:**
  - **Ensaio na cópia da maior rede de verdade**, restaurada fora da produção, antes do primeiro uso: o ensaio sintético mede a escala, mas não a forma dos dados reais.
  - **O `lock_timeout` do `sl_app`**, com análise própria (acima).
  - **Fila fiscal sem limite de tentativas.** A NFS-e presa não atrapalha mais o lacre, porque a reserva conta como "na fila". Mas continua sendo tentada para sempre numa rede ativa.
