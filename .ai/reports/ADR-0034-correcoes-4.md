# ADR-0034: correções da terceira revisão (quarta versão, 02/12/2026)

Os 19 achados de `.ai/reports/ADR-0034-revisao-3.md`, um por um: o que foi feito (ou por que não se aplica), onde e o teste que cobre. A branch `feature/claude-m15-eliminacao-da-rede` recebeu o `develop` de 02/12 antes das correções. Ela continua **sem junção e sem publicação**: falta uma revisão independente desta versão.

## O desenho novo, em uma página

1. **O estado "encerrando"** (`tenant-close --start`, `tenants.closing_started_at`). A rede para de receber dado novo ANTES do retrato da exportação final:
   - as rotinas e as filas a pulam (`job_tenant_ids` e `tenantStillActive`, conferido em cada transação);
   - o webhook guarda o que chega em `held_message_events`;
   - as telas recusam, menos o login, o perfil e a exportação;
   - os comandos e os scripts recusam;
   - o seed a pula.
2. **A exportação final** é tirada 5 minutos depois do começo e sem envio externo em andamento, com a impressão digital (versão 2).
3. **O lacre** confere a impressão. Se bate, suspende e lacra na mesma transação. Se não bate, não grava nada, e basta outra exportação final: o processo converge.
4. **A eliminação sem DDL**: política de DELETE do dono, gatilhos que deixam de disparar só na rede em eliminação (`tenant_purge_target()`, com `app.purge_tenant_id`), etapas curtas na ordem das chaves estrangeiras com VACUUM, e retomada.
5. **A vez entre o deploy e as operações longas** (`deploy-gate`).

Os arquivos principais:
- `apps/api/prisma/migrations/20261202110000_m15_encerramento_e_eliminacao/migration.sql`
- `apps/api/src/scripts/platform/tenant-close.ts`
- `apps/api/src/scripts/platform/tenant-purge.ts`
- `apps/api/src/scripts/platform/db-limits.ts`
- `apps/api/src/scripts/platform/platform-lock.ts`
- `apps/api/src/scripts/deploy-gate.ts`
- `apps/api/src/scripts/platform/tenant-export/fingerprint.ts`
- `apps/api/src/core/tenancy/tenant-active.ts`
- `apps/api/src/core/auth/session.guard.ts`
- `apps/api/src/modules/messaging/inbound-messages.service.ts`

Os testes novos ou reescritos ficam em `apps/api/test/platform/`:
- `tenant-purge.e2e.test.ts`
- `tenant-closing.e2e.test.ts`
- `tenant-purge-ensaio.e2e.test.ts`
- `platform-lock.e2e.test.ts`

E em `apps/api/src/scripts/platform/db-limits.test.ts`.

## Os achados

| # | Gravidade | Situação | Onde | Teste |
|---|---|---|---|---|
| 1 | alta | Resolvido | `tenant-active.ts`, `tenant-close.ts` (`inFlightWork`), `run-export.ts` | `tenant-closing` (lista velha), `tenant-purge` (envio em andamento), suítes do `develop` |
| 2 | alta | Resolvido | `tenant-close.ts`, `platform.ts` (saídas 0/3/4/2) | `tenant-closing`, `tenant-purge` (lacre converge) |
| 3 | alta | Resolvido | `inbound-messages.service.ts`, `message-queue.service.ts`, migração (`held_message_events`) | `tenant-closing` (SAIR digitado na suspensa; guardado e aplicado) |
| 4 | média | Resolvido | `tenant-purge.ts` (`ALLOWED_AFTER_CLOSE`, contagens do lacre) | `tenant-purge` (recusas da eliminação) |
| 5 | média | Resolvido | `tenant-active.ts`, `tenant-close.ts`, `tenant-purge.ts` (contagens) | como o 1 e o 4 |
| 6 | média | Resolvido | `permission-catalog.ts`, `platform-ops.ts` (`reactivateTenant`) | `tenant-purge` (seed) |
| 7 | média | Não se aplica mais (sem LOCK TABLE) | `tenant-purge.ts` | `tenant-purge` (outras redes durante a eliminação) |
| 8 | média | Resolvido | `db-limits.ts`, `fingerprint.ts` (`bound`), `tenant-close.ts`, `tenant-purge.ts` | `db-limits.test.ts`; os fluxos rodam com os prazos |
| 9 | média | Resolvido (sem ACCESS EXCLUSIVE); ADR e ajuda corrigidos | `tenant-purge.ts`, `platform.ts` | `tenant-purge` (outras redes durante a eliminação) |
| 10 | média | Resolvido | `tenant-close.ts` (começo), migração | `tenant-closing` |
| 11 | média | Resolvido (sem DDL e com a vez do deploy) | migração, `tenant-purge.ts`, `platform-lock.ts`, `deploy-gate.ts`, `start.sh` | `tenant-purge`, `platform-lock` |
| 12 | baixa | Resolvido | `run-recovery.ts`, `catalog-import-vaccines.ts`, `patients-import.ts`, `permission-catalog.ts` | `tenant-purge` (recuperação na lacrada) |
| 13 | baixa | Resolvido | `tenant-close.ts` (`closingReference`) | `tenant-purge` (lacre depois da reativação) |
| 14 | baixa | Resolvido | `fingerprint.ts` (versão 2) | `tenant-purge` (a impressão e a fila) |
| 15 | baixa | Resolvido (ADR corrigido; a recuperação recusa com explicação) | `run-recovery.ts`, `fingerprint.ts` | `tenant-purge` e `tenant-closing` (recuperação) |
| 16 | baixa | Resolvido | `tenant-purge.ts` (`purgeStructureProblems` na conferência sem trava) | `tenant-purge` (lista da eliminação) |
| 17 | baixa | Não se aplica mais (sem NOWAIT nas tabelas; VACUUM com SKIP_LOCKED) | `tenant-purge.ts` | `tenant-purge` (outras redes durante a eliminação) |
| 18 | baixa | Não se aplica mais (sem índice temporário); índices fixos nas chaves para tabelas grandes (58, quase todos parciais) | migração, `tenant-purge.ts` (`SMALL_PARENT_TABLES`) | `tenant-purge-ensaio`, `tenant-purge` (lista) |
| 19 | baixa | Resolvido (e garantido pelo banco) | `tenant-exports.service.ts`, migração (SELECT por coluna) | `tenant-export` (o sl_app não lê a coluna) |

### 1. As rotinas leem a lista uma vez por rodada (alta)

- **Feito:**
  - o `develop` trouxe a conferência da rede em cada transação: `tenantStillActive` com `FOR SHARE`, na reserva e antes de cada chamada externa (correção do ADR-0026);
  - aqui ela passou a exigir também a rede fora do encerramento, e `job_tenant_ids()` também;
  - a exportação final e o lacre esperam o envio externo em andamento (`inFlightWork`: NFS-e ou RNDS "em processamento" e mensagem com tentativa sem resultado, nos últimos 10 minutos). O resultado de uma emissão já feita continua sendo gravado, mas antes do retrato.
- **Por que assim:** o `FOR SHARE` faz o UPDATE do começo do encerramento esperar as transações das rotinas em curso. Uma rotina ou termina antes do começo, ou já o enxerga. Uma chamada externa já iniciada grava o resultado, e esse resultado precisa estar no arquivo: por isso é o retrato que espera, e não a rotina que descarta.
- **Testes:**
  - `tenant-closing.e2e`: com a lista da rodada lida antes (`activeTenantIds` simulado), o job e a fila não fazem nada na rede em encerramento;
  - `tenant-purge.e2e`, "o lacre espera o envio em andamento";
  - as suítes do `develop` (fiscal, emissor nacional, agenda, RNDS e importação), com a rede suspensa no meio da rodada e entre a reserva e a emissão.

### 2. O fluxo real não chega ao lacre (alta)

- **Feito:**
  - o estado "encerrando" começa antes do retrato e congela a rede: rotinas, filas, webhook, telas, comandos e seed;
  - o lacre não suspende nada antes de comparar: a suspensão é gravada junto com o lacre, na mesma transação, só se a impressão bate;
  - se mudou, nada é gravado e a rede continua em encerramento: basta outra exportação final, sem reativar;
  - códigos de saída distintos: 0 lacrada, 3 falta um passo, 4 mudou, 2 recusa.
- **Testes:**
  - `tenant-closing.e2e`: um dia de job e de fila, um aviso de lida, uma resposta e um SAIR entre o começo e o lacre, e o lacre fecha com a exportação final real;
  - `tenant-purge.e2e`, "o lacre: o que mudou depois do retrato recusa sem gravar nada, e uma exportação final nova converge".

### 3. O webhook descartava o SAIR de toda rede suspensa (alta)

- **Feito:**
  - as funções do webhook voltaram ao comportamento do `develop`, sem filtro de situação: a migração antiga da branch não existe mais;
  - a rede só suspensa recebe tudo, inclusive o SAIR digitado (`outbound_message_by_phone_hash`);
  - na rede em encerramento ou lacrada, o que chega (a situação e a resposta) fica em `held_message_events`, fora das tabelas que o lacre confere;
  - na reativação, a fila de mensagens aplica o guardado, na ordem e pelo mesmo caminho do webhook (`applyHeld`), antes de reservar qualquer envio. Nada se perde, e um SAIR guardado vale antes do primeiro envio;
  - na rede em eliminação ou eliminada, o que chega é ignorado;
  - a decisão é tomada na transação, com `FOR SHARE` na linha da rede.
- **Testes:** `tenant-closing.e2e`:
  - "rede só suspensa": o SAIR digitado vale, e na reativação o aviso para ela sai como "não enviada";
  - "em encerramento e lacrada": guarda a lida, a confirmação e o SAIR; na reativação, a oposição vale, o agendamento fica confirmado e os eventos entram.

### 4. A defesa da eliminação só contava auditoria com ator (média)

- **Feito:**
  - o filtro foi invertido: qualquer ação depois do lacre, com ator ou sem, recusa, menos as que a rede suspensa gera (`ALLOWED_AFTER_CLOSE`: `auth.login_failed` e `auth.account_locked`). "Depois" vale pela hora do registro ou pela hora da gravação, que está no id (uuidv7, gerado pelo banco): uma linha gravada com a hora de antes também aparece;
  - o lacre sem as contagens gravadas também recusa;
  - a contagem de cada tabela é comparada com a do lacre, gravada em `tenant.closed` (só números), menos as tabelas que não saem no arquivo, a auditoria e o guardado. Isso pega a gravação sem auditoria;
  - as duas conferências aparecem na conferência sem `--confirm`.
- **Teste:** `tenant-purge.e2e`, "a eliminação recusa: antes do prazo, ação depois do lacre (com ator ou sem) e linha gravada sem auditoria":
  - o login recusado passa;
  - `fiscal.document_authorized` sem ator recusa;
  - uma linha gravada depois do lacre com a hora de antes recusa;
  - um evento `read` sem auditoria recusa, com a tabela e as contagens.

### 5. A espera de 5 minutos não cobria as filas (média)

- **Feito:** a conferência em cada transação, com `FOR SHARE` (achado 1), o encerramento antes do retrato (achado 2), a espera do envio em andamento no retrato e no lacre, e as contagens na eliminação como reserva (achado 4). A espera de 5 minutos ficou só para as transações da API em curso, entre o começo e o retrato.
- **Testes:** os do 1 e do 4.

### 6. O seed de permissões gravava em todas as redes (média)

- **Feito:**
  - `grantIntroducedCodes` pula a rede em encerramento, lacrada, em eliminação ou eliminada;
  - a reativação concede, com as mesmas regras, os códigos introduzidos enquanto a rede estava parada (`grantCodesIntroducedSince`, por `permissions.introduced_at` desde o começo do encerramento);
  - a regra para migrações com carga por rede está no ADR.
- **Teste:** `tenant-purge.e2e`, "o seed de permissões pula a rede em encerramento; a reativação concede o que entrou nesse tempo".

### 7. O LOCK TABLE ... NOWAIT falhava com o autovacuum (média)

- **Não se aplica mais.** A eliminação não trava tabela nenhuma: o DELETE pega ROW EXCLUSIVE, que não conflita com o autovacuum, as leituras nem as gravações das outras redes. O VACUUM de cada etapa usa `SKIP_LOCKED`: pula a tabela em que o autovacuum já está.
- **Teste:** `tenant-purge.e2e`, "a eliminação sem DDL…". Entre as etapas, outra rede lê e grava nas mesmas tabelas com `lock_timeout` de 1 s; os gatilhos, as políticas, o RLS e os índices ficam idênticos.

### 8. O prazo não valia para cada passo (média)

- **Feito (`db-limits.ts`):**
  - `statement_timeout` antes de cada consulta pesada, com o que falta: a comparação da impressão recebe o `bound` e o chama antes de cada tabela, e cada etapa da eliminação também;
  - `transaction_timeout` (PostgreSQL 17+, a produção é 18) como teto rígido, que encerra a sessão e solta as travas mesmo no meio de um comando;
  - `client_connection_check_interval` e `idle_in_transaction_session_timeout` no lacre e na eliminação;
  - P2028 tratado como prazo vencido.
  - Não há mais `CREATE INDEX` em série. A eliminação em etapas não tem um prazo único de 60 minutos: cada etapa tem o dela, e a retomada continua.
- **Testes:** `db-limits.test.ts` (o reconhecimento dos erros e o prazo de cada passo); os fluxos do lacre e da eliminação rodam com os prazos ligados.

### 9. A eliminação derrubava a API de todas as redes (média)

- **Feito:** sem ACCESS EXCLUSIVE, as leituras, o login e o `/health` das outras redes não esperam a eliminação. O ADR e a ajuda do comando dizem o que pesa: o VACUUM no disco.
- **Não feito, de propósito:** o `lock_timeout` do `sl_app`. Ele era mitigação da trava exclusiva, que não existe mais, e mudaria toda transação da API: fica fora deste escopo.
- **Teste:** o mesmo do 7.

### 10. O congelamento começava só na suspensão (média)

- **Feito:** a marca da plataforma pedida (`closing_started_at`), gravada antes da exportação final. Ela é excluída em `job_tenant_ids()`, na conferência em cada transação, no webhook (que guarda) e no link .ics, e é limpa pela reativação. A API fica só com o login, o perfil e a exportação (`@AllowWhileClosing`; as outras rotas recusam com `access.forbidden` e a explicação no `detail`).
- **Testes:** `tenant-closing.e2e`, com o job e o webhook entre a entrega e o lacre e as telas recusando; `tenant-purge.e2e`, "o começo do encerramento…".

### 11. A trava exclusiva de todas as tabelas e o deploy no meio (média)

- **Feito:**
  - a eliminação saiu do DDL, como o achado pede: a política `tenant_purge_delete` (e `tenant_purge_read`) do dono e os gatilhos de "só inclusão" com o DELETE num gatilho próprio, que não dispara na linha da rede em eliminação (`tenant_purge_target()` confere `app.purge_tenant_id`, o papel dono e a rede lacrada e em eliminação);
  - para o deploy, que ainda esperaria atrás do retrato da exportação e do lacre (ACCESS SHARE por minutos) e das etapas da eliminação: a vez da plataforma (`platform-lock.ts`). As operações longas seguram a trava compartilhada e não começam durante um deploy; o `deploy-gate.ts`, no `start.sh`, espera até 30 minutos ou desiste com 75 sem tocar no banco (nada de P3009).
- **Testes:**
  - `tenant-purge.e2e`: a eliminação completa sem mexer em gatilho, política, RLS ou índice; "o banco só deixa apagar a rede lacrada em eliminação, e só pelo comando do dono";
  - `platform-lock.e2e`.

### 12. admin:recover, cargas e seed não recusavam a rede lacrada (baixa)

- **Feito:**
  - `admin:recover` (na prévia e na execução) recusa a rede lacrada, em eliminação ou eliminada, e aponta a reativação;
  - `catalog:import-vaccines` e `patients:import` recusam a rede em encerramento, lacrada ou eliminada;
  - o seed segue o achado 6.
- **Teste:** `tenant-purge.e2e`, "a recuperação do administrador…" (na rede lacrada, recusa). As duas cargas são comandos de terminal sem teste próprio: a recusa é a mesma conferência (`isFrozen(tenantPhase(...))`), coberta pelos outros testes.

### 13. O novo lacre aceitava a exportação antiga (baixa)

- **Feito:** o lacre só aceita a exportação final tirada durante o encerramento em curso: a impressão versão 2, com o retrato pelo menos 5 minutos depois de `closing_started_at`. A reativação limpa o começo, então a exportação antiga nunca serve. O prazo de 30 dias conta da nova confirmação.
- **Teste:** `tenant-purge.e2e`, "o lacre…": reativa, começa de novo, e o lacre espera "Falta a exportação final".

### 14. A situação da fila fiscal no resumo; as tentativas da RNDS (baixa)

- **Feito:**
  - impressão versão 2: "em processamento" conta como "na fila" no resumo, tanto da NFS-e quanto da RNDS (`NORMALIZED_COLUMNS`);
  - as colunas de tentativa da RNDS em `VOLATILE_COLUMNS`;
  - a nota que ficou em "em processamento" para sempre (a API reiniciada no meio do lote) não atrapalha: no resumo é "na fila", e a espera do envio em andamento só conta os últimos 10 minutos.
- **Teste:** `tenant-purge.e2e`, "a impressão…": a reserva e a nova tentativa não mudam o resumo; a confirmação muda.

### 15. A recuperação recusava o lacre quando fazia mais que senha e MFA (baixa)

- **Feito:** o ADR foi corrigido (só a redefinição de senha e de MFA passa). Na rede em encerramento, o `admin:recover` recusa quando precisaria reativar a conta, recriar o vínculo, criar papéis ou devolver permissões, e explica o caminho (cancelar o encerramento, recuperar, recomeçar). A redefinição de senha por e-mail (ADR-0035) entrou em `ALLOWED_AFTER_EXPORT`.
- **Testes:**
  - `tenant-purge.e2e`: a recusa, sem gravar nada, quando o papel e o vínculo teriam de ser criados;
  - `tenant-closing.e2e`: a redefinição de senha e de MFA passa.

### 16. A recusa por tabela de fora só aparecia com o sistema travado (baixa)

- **Feito:** a consulta das chaves estrangeiras de fora, de qualquer schema, faz parte de `purgeStructureProblems`, chamada na conferência sem `--confirm` e na conferência sem trava, antes de qualquer coisa. Ela confere também a lista, a ordem, as políticas e os gatilhos. O passo "travado" agora trava só a linha da rede.
- **Teste:** `tenant-purge.e2e`, "a lista da eliminação…": uma tabela nova, uma tabela de outro schema apontando para `patients`, um gatilho sem a exceção e uma política a menos aparecem.

### 17. NOWAIT nunca fazia o autovacuum ceder (baixa)

- **Não se aplica mais:** não há LOCK TABLE nem NOWAIT nas tabelas (achado 7).

### 18. O limite de 5 milhões construía índice caro (baixa)

- **Não se aplica mais:** não há índice temporário.
- **O custo que o índice resolvia continua existindo e foi tratado de outro jeito:** a conferência das chaves estrangeiras sem índice ao apagar as linhas de cima. Há 272 chaves sem índice entre as tabelas da rede.
  - Os 9 índices parciais fixos dos dois ciclos, que saem num só comando.
  - Os 49 índices fixos, quase todos parciais, nas chaves que apontam para tabelas que crescem com o uso (pessoas, vendas, títulos, lotes, entradas…). O ensaio mostrou que o VACUUM sozinho não bastava: as linhas da rede vizinha continuam na tabela de baixo.
  - As tabelas de catálogo (`SMALL_PARENT_TABLES`) ficam sem, e o teste falha se aparecer chave nova sem índice para outra tabela.
  - As etapas seguem a ordem das chaves, com o VACUUM depois de cada uma.
- **Teste:** `tenant-purge-ensaio.e2e`.

### 19. A API carregava a impressão nos updates (baixa)

- **Feito:** os três updates devolvem só o id. O banco garante: o SELECT do `sl_app` em `tenant_exports` passou a ser por coluna, sem `fingerprint`.
- **Teste:** `tenant-export.e2e`: o `sl_app` recebe "permission denied" na coluna, e todo o fluxo da exportação pela API continua passando.

## Decisões tomadas

1. **A eliminação em etapas, sem volta depois do começo, em vez de uma transação única.**
   - Numa transação única, ninguém pode limpar o que ela apagou até o fim. A conferência das chaves leria, para cada linha apagada da tabela de cima, as linhas mortas da tabela de baixo.
   - Em etapas, cada uma curta, ninguém trava nada por mais que uma etapa, e não há o penhasco dos 60 minutos.
   - O ponto sem volta passou a ser o começo: ele é gravado só depois de toda a conferência, com a linha da rede travada, e o banco recusa a reativação dali em diante.
   - Uma interrupção deixa a rede "em eliminação", e o mesmo comando continua. É mais seguro para a operação e não muda o que é apagado.
2. **O retrato depois do começo do encerramento.** O congelamento vem antes do retrato. A espera de 5 minutos e a do envio em andamento fecham a janela das transações em curso. O lacre suspende só se a impressão bate.
3. **O webhook guarda, não descarta.** Na rede em encerramento ou lacrada, nada entra nas tabelas conferidas e nada se perde. A alternativa, o HMAC do número com a oposição pendente, perderia as respostas de confirmar e remarcar, que o `develop` decidiu preservar.
4. **As telas da rede em encerramento recusam com `access.forbidden` e `detail`, sem contrato novo.** O aviso próprio na tela fica para o Codex.
5. **A exportação comum não tem mais impressão:** só a final é conferida, e a comum fica mais rápida.
6. **As três migrações da branch viraram uma só, depois da última do `develop`.** Elas nunca foram publicadas, e a do webhook mudava o comportamento da produção. Uma só migração evita qualquer estado intermediário e a ordem trocada com `20261202100000`.
7. **A vez do deploy** (`deploy-gate`): os deploys esperam as operações longas da plataforma, inclusive a exportação que já existe (ADR-0027).
8. **Índices fixos nas chaves estrangeiras para tabelas grandes**, criados pela migração (DDL de migração, não da eliminação). Sem DDL na eliminação, não há índice temporário, e o ensaio mostrou o tempo quadrático sem eles (achado 18). O custo é a manutenção desses índices nas gravações: quase todos são parciais, nas colunas que só às vezes têm ligação.
9. **Compatível com a M15-5 A.** A rede suspensa que vai encerrar é reativada só para a entrega, registrada na auditoria da plataforma, com o acesso restrito à exportação, e o lacre a suspende de novo.

## Ensaio

`tenant-purge-ensaio.e2e.test.ts`, numa rede sintética e na vizinha do mesmo tamanho, no `sl_integ_test`. Por pessoa:
- um consentimento dado por outra pessoa;
- um contato do CRM;
- um "visto recentemente";
- duas doses de outro local;
- cinco linhas de auditoria.

São 200 usuários a mais em cada rede. As chaves sem índice para `patients`, `users` e `units` são exercitadas.

Medido no Mac de desenvolvimento, em 02/12/2026, sem paralelismo:

| Pessoas por rede | Linhas da rede | Impressão (retrato) | Lacre | Eliminação | Etapas mais lentas |
|---|---|---|---|---|---|
| 5.000 | ~55 mil | 0,3 s | 0,4 s | 4,3 s | — |
| 20.000 | ~220 mil | 1,1 s | 1,1 s | 4,9 s | `users` 2,1 s; `patients` 1,4 s |
| 100.000 | ~1,1 milhão | 5,3 s | 5,4 s | 26 s | `users` 14 s; `patients` 7,3 s |

- **Antes dos índices, a eliminação crescia com o quadrado do volume.** Com 20 mil pessoas, levava 40 s: `patients` 24 s e `consent_events` 13,5 s. A conferência das chaves sem índice lia a tabela de baixo (com a rede vizinha) para cada pessoa apagada, e o VACUUM não resolve, porque as linhas da vizinha continuam lá.
- **A migração passou a criar 49 índices**, a maioria parcial (só as linhas com a ligação), nas chaves que apontam para tabelas que crescem com o uso. Fora elas, só as tabelas de catálogo (`SMALL_PARENT_TABLES`) ficam sem índice, e o teste da lista confere. Com eles, a eliminação ficou linear (5 vezes o volume, 5,4 vezes o tempo).
- **O que ainda cresce** é a etapa `users`: poucos usuários, cada um conferido contra as tabelas de baixo, de todas as redes, nas chaves de autoria sem índice. Ela fica em segundos a minutos e deve ser medida no ensaio da cópia real.
- **O VACUUM das etapas** não mudou o tempo deste ensaio (4,6 s sem ele com 20 mil pessoas), porque com os índices a conferência não passa pelas linhas apagadas. Ele fica, por ser barato e não travar nada (`SKIP_LOCKED`): com mais redes no banco, o plano da conferência usa os índices que começam por `tenant_id`, e aí as linhas apagadas pesariam. Ele também devolve o espaço logo.
- **Como rodar:** `SL_ENSAIO_PESSOAS=100000` (e `SL_ENSAIO_SEM_VACUUM=1`) no `tenant-purge-ensaio.e2e.test.ts`. Na suíte, 5 mil pessoas.

## O que ficou pendente

- Uma revisão independente desta versão antes da junção.
- O ensaio numa cópia restaurada da maior rede real, fora da produção, antes do primeiro uso.
- O aviso da rede em encerramento na tela (tarefa futura do Codex).
- O `lock_timeout` do `sl_app`, fora do escopo (achado 9).
- A fila fiscal sem limite de tentativas, que não atrapalha mais o lacre.
- **Bancos locais.** As três migrações antigas da branch, se estiverem aplicadas num banco de desenvolvimento (não no `sl_integ_test`), precisam do `db:reset:dev` nele: os nomes mudaram.

## Verificação

`bash ferramentas/verificar.sh` na worktree (banco `sl_integ_test`, web na porta 3191), em 03/12/2026, sobre o commit `1115a72`. Ele juntou de novo o `develop`, que tinha estabilizado dois testes do web; esses testes falharam por tempo nas duas primeiras rodadas, numa máquina carregada.

- contratos: 18 arquivos, 289 testes;
- web: 161 arquivos, 2.915 testes;
- API: 139 arquivos (5 pulados), 1.489 testes (30 pulados);
- contrato OpenAPI em dia;
- scope guard sem restrição (a branch não é do Codex);
- gitleaks sem vazamento;
- auditoria das dependências de produção: 1 vulnerabilidade abaixo do nível alto, que é o limite do comando (o status já registra o aviso baixo do `node-forge`, que espera a idade mínima);
- Playwright: 278 testes passando.

Terminou com "Tudo certo.".

**A migração no banco de teste.** No `sl_integ_test`, ela foi aplicada em duas partes durante o trabalho: o corpo e depois o bloco dos 49 índices, rodado à mão com o mesmo texto. Uma aplicação do zero acontece na CI e no próximo `db:reset` de um banco local.
