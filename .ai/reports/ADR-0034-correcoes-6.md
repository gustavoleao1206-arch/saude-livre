# ADR-0034: correções da quinta revisão (sexta versão, 03/12/2026)

Os achados de `.ai/reports/ADR-0034-revisao-5.md` (quinta revisão independente, revisores D e E, só leitura), um por um: o que foi feito (ou por que ficou como está), onde e o teste que cobre. Nenhum achado alto. A branch `feature/claude-m15-eliminacao-da-rede` recebeu antes o `develop` de 03/12 (contratos 0.37.0) e continua **sem junção e sem publicação**.

## O que mudou, em uma página

1. **A impressão grava as listas do dia (versão 3), e a eliminação confere só com elas (E1).** As colunas, as expressões, as tabelas fora da conferência, as ações aceitas e as oposições que estavam no retrato. O começo da eliminação e a conferência sem `--confirm` refazem a mesma comparação: cada coluna precisa existir, e o tipo alargado passa (o resumo é do texto).
2. **Reabrir o encerramento** (`tenant-close --reopen`) desfaz o lacre e volta ao encerramento numa transação só. O lacre guarda a suspensão de antes, e a reativação a devolve (E2).
3. **O webhook trava a linha da rede lacrada antes de guardar**, e o começo da eliminação reconta as oposições logo antes do ponto sem volta. Na rede em eliminação, fica só a contagem, na auditoria da plataforma (E3).
4. **Os índices conferidos por duas migrações**, a migração principal com as travas pegas de uma vez (3 s), o gate sem espera e o tempo do deploy medido (D1, D2, D3).
5. **O resto dos baixos:** o adendo com o SHA-256 conferido e sem telefone, os prazos e a recusa clara da conferência, as travas que acompanham a conexão, os lotes em ordem do `id`, a lista das redes com o guardado que falhou e o `--confirm` no começo do encerramento.

Os arquivos principais:
- `apps/api/src/scripts/platform/tenant-export/fingerprint.ts`;
- `apps/api/src/scripts/platform/tenant-purge.ts`, `tenant-close.ts`, `tenant-addendum.ts`, `platform-ops.ts`, `platform-lock.ts`;
- `apps/api/src/scripts/platform.ts` e `apps/api/src/scripts/deploy-gate.ts`;
- `apps/api/src/modules/messaging/inbound-messages.service.ts` e `apps/api/src/modules/auth/auth.service.ts`;
- `apps/api/prisma/migrations/20261202110000_m15_encerramento_e_eliminacao/migration.sql` e as novas `20261202120061_m15_indices_validos_antes_do_drop` e `20261202120063_m15_indices_validos` (o `DROP` do índice antigo passou a ser a `…062`);
- `infra/production/README.md`.

## Os achados

| # | Gravidade | Situação | Onde | Teste |
|---|---|---|---|---|
| E1 | média | Resolvido | `fingerprint.ts` (versão 3, `mode: 'purge'`), `tenant-purge.ts` (`evaluatePurge` com a impressão, nas duas conferências) | `tenant-purge` (B2: coluna nova, tipo alargado, coluna sumida, listas mudadas; a conferência e o começo dizem o mesmo; a regra das migrações de dados) |
| E3 | média | Resolvido | `inbound-messages.service.ts` (`lockedPhase` na lacrada, `noteIgnored`), `tenant-purge.ts` (recontagem), migração (`note_ignored_webhook`) | `tenant-purge` (E3, E6); `tenant-closing` (o webhook com a linha travada; a rede em eliminação) |
| E2 | média | Resolvido | `tenant-close.ts` (o lacre guarda a suspensão; `reopenClosing`), `platform-ops.ts` (`reactivateTenant`), `platform.ts` (`--reopen`) | `tenant-purge` (E2) |
| D1 | média | Resolvido; o `lock_timeout` só para o CONCURRENTLY não é possível no Prisma (documentado) | migrações `…061` e `…063`, `tenant-purge.ts` (`purgeStructureProblems`), README | `tenant-purge` (lista: nenhum índice inválido); a verificação aplica as 136 migrações |
| D2 | média | Resolvido | migração principal (`SET LOCAL lock_timeout = '3s'`, a conferência da transação única, um `LOCK TABLE` no começo, `tenants` por último), comentário e README | a verificação aplica a migração; a conferência da transação única roda nela |
| D3 | média | Resolvido; o Coolify é do dono (documentado) | `deploy-gate.ts` (espera 0), README (o health check, a medida) | medido: 64 migrações em 0,2 s |
| D4 | baixa | Resolvido | README ("Migração que falhou (P3009)": não existe, inválido ou válido) | — |
| D5 | baixa | Resolvido | `inbound-messages.service.ts` (`SET LOCAL lock_timeout TO DEFAULT` depois da trava) | `tenant-closing` (o webhook com a linha travada) |
| D6 | baixa | Resolvido | `platform-lock.ts` (erro tratado, keepalive), `deploy-gate.ts` | `tenant-purge` (a trava que cai) |
| D7 | baixa | Resolvido | `auth.service.ts` (sobrou uma na escolha: entra nela) | `same-email` (a rede em encerramento ou lacrando fora da escolha) |
| D8 | baixa | Registrado no ADR | — | — |
| D9 | baixa | Resolvido (o texto segue o código) | README, ADR §6, a ajuda do `platform` | — |
| D10 | baixa | Resolvido no comando | `platform.ts` (`--start --confirm <rede>`) | — (ver abaixo) |
| D11 | baixa | Resolvido | `platform-ops.ts` (`heldFailing`), `platform.ts` | `tenant-closing` (A2: a lista das redes mostra) |
| E4 | baixa | Resolvido | `tenant-addendum.ts`, `platform.ts` | `tenant-purge` (B1) |
| E5 | baixa | Resolvido | `tenant-purge.ts` (`inCheckTransaction`) | `tenant-purge-ensaio` (a conferência com 100 mil pessoas) |
| E6 | baixa | Resolvido | `tenant-purge.ts` (`startPurge`) | `tenant-purge` (E3, E6) |
| E7 | baixa | Resolvido | `platform-lock.ts` (`assertHeld`), `tenant-purge.ts` (`stillHeld` antes de cada etapa), `platform.ts` | `tenant-purge` (a trava que cai) |
| E8 | baixa | Resolvido | `tenant-purge.ts` (lotes em ordem do `id`, o `DELETE` de segurança, `MAX_CYCLE_TRIGGER_EVENTS`) | `tenant-purge` (as eliminações); `tenant-purge-ensaio` |
| E9 | testes | Resolvido | — | ver abaixo |

### E1. A impressão do começo da eliminação usava as listas do código de hoje (média)

- **A impressão versão 3** grava o que foi usado no dia: as colunas com o tipo (já gravava), as expressões do resumo (`expressions`), as tabelas de rede que ficaram fora da conferência (`skippedTables`), as ações aceitas depois do arquivo (`allowedActions`) e as oposições guardadas que estavam no retrato (`heldOptOuts`).
- **A conferência da eliminação** (`compareFingerprint` com `mode: 'purge'`) refaz o resumo só com isso, sem as listas do código de hoje:
  - cada coluna gravada precisa existir; o tipo pode ter mudado, porque o resumo é do texto da linha (`ROW(...)::text`): um tipo alargado (um `int` que virou `bigint`, um `varchar` maior) dá o mesmo texto e o mesmo resumo;
  - coluna nova não entra;
  - tabela ou coluna sumida recusa, e a conferência diz qual (`missing`);
  - tabela nova com linha da rede recusa, menos as que ficaram fora da conferência no dia;
  - as ações aceitas são as do dia.
- **A mesma comparação nas duas conferências.** A conferência sem `--confirm` refaz a impressão (com o prazo longo, E5) e diz o mesmo que o começo. O pré-teste sem trava do `--confirm` não a refaz (é cara); o começo refaz, com a linha travada.
- **As recusas apontam o caminho:** `tenant-close --slug <rede> --reopen` e uma exportação final nova (E2).
- **Uma migração que grava em todas as redes.** Decisão: ela não toca a rede congelada. Toda migração de dados depois desta filtra as redes que operam (`job_tenant_ids()`, ou `closing_started_at IS NULL`). Uma migração que mexesse na rede lacrada mudaria dado que está no arquivo entregue, e a eliminação recusaria, com razão. A regra virou teste: ele lê as migrações depois da do encerramento e acha o INSERT, o UPDATE e o DELETE em tabela de rede sem o filtro.
- **Uma migração de contração** (apagar ou renomear uma coluna de rede) com uma rede lacrada à espera da eliminação faz a eliminação dela recusar (coluna sumida). É o comportamento seguro: o operador reabre o encerramento e tira uma exportação final nova. Fica no ADR como regra de operação: a contração espera as redes lacradas.
- **As expressões gravadas entram no SQL da conferência.** Só o papel dono grava a impressão (o `sl_app` não tem INSERT nem UPDATE na coluna, conferido no teste), e a conferência aceita só as expressões conhecidas (`KNOWN_EXPRESSIONS`); uma desconhecida recusa.
- **Testes** (`tenant-purge`): numa transação desfeita, uma coluna nova e um tipo alargado passam na conferência da eliminação e não no lacre; uma coluna sumida recusa e aparece em `missing`. Uma impressão tirada com outras listas (uma coluna a mais entre as voláteis) passa na conferência da eliminação e não no lacre. O UPDATE sem auditoria aparece igual na conferência sem `--confirm` e no começo. A regra das migrações de dados.

### E3. Um SAIR chegado durante o começo da eliminação era apagado (média)

- **O webhook na rede lacrada** trava a linha dela (`FOR SHARE`, no máximo 2 s) e relê a fase antes de guardar. O começo da eliminação trava a mesma linha (`FOR NO KEY UPDATE NOWAIT`) durante toda a conferência: o webhook espera e desiste (o WhatsApp tenta de novo, e aí a rede está em eliminação), ou guarda antes e o começo vê. Na rede em encerramento ou lacrando, ele continua guardando sem travar (o lacre nunca espera o webhook).
- **A recontagem** das oposições não entregues logo antes do `UPDATE purge_started_at`, na mesma transação.
- **Na rede em eliminação ou eliminada**, o webhook ignora e grava só a contagem por tipo em `platform_events` (`tenant.webhook_ignored`, com `{ kind }`, sem dado pessoal). O `sl_app` não grava na auditoria da plataforma: uma função do dono (`note_ignored_webhook`, SECURITY DEFINER) grava só para a rede com a eliminação começada e com o `app.tenant_id` dela.
- **Testes.** `tenant-purge` (E3): uma oposição guardada por outra conexão no meio do começo faz o começo recusar; o `FOR SHARE` do `sl_app` desiste em 2 s durante o começo; a função grava só para a rede em eliminação. `tenant-closing`: na rede lacrada, com a linha travada, o webhook falha sem guardar e, solta a linha, guarda; na rede em eliminação, a situação e o SAIR são ignorados, e a plataforma guarda as duas contagens.

### E2. Desfazer o lacre de uma rede que estava suspensa a deixava operando (média)

- O lacre não apaga mais `pre_closing_suspended_*`: a suspensão de antes do encerramento fica guardada até a rede sair do encerramento.
- A reativação de uma rede lacrada que estava suspensa a devolve suspensa, com a data e o motivo de antes (como o cancelamento já fazia), e concede os códigos que entraram no catálogo nesse tempo (antes, a volta à suspensão os pulava; o seed não alcança a rede em encerramento).
- **`tenant-close --slug <rede> --reopen`** (`reopenClosing`): desfaz o lacre numa transação só e devolve a rede ao encerramento, com o login só de quem baixa e sem dado novo. O registro `tenant.closing_reopened` vai na mesma transação. As recusas da eliminação (mudou depois do lacre, as contagens, a exportação que não é a última) apontam para ele.
- **Teste** (`tenant-purge`, E2): a rede suspensa, encerrada e lacrada guarda a suspensão; reaberta, volta ao encerramento; lacrada de novo e reativada, volta suspensa com a data e o motivo de antes.

### D1. Um índice inválido podia passar em silêncio (média)

- `…061_m15_indices_validos_antes_do_drop`: antes de apagar o índice único antigo, os dois que o substituem precisam existir e estar válidos. Sem isso, um índice inválido (pulado pelo `IF NOT EXISTS` de uma nova tentativa) deixaria as respostas do WhatsApp sem unicidade.
- `…063_m15_indices_validos`: todos os 60 índices das migrações anteriores existem e estão válidos.
- A conferência da estrutura da eliminação recusa qualquer índice inválido, e o teste da lista confere que não há nenhum.
- **O `lock_timeout` só para o CONCURRENTLY:** o Prisma roda o arquivo de um comando só fora de transação, e com um `SET` junto o banco recusa (`CREATE INDEX CONCURRENTLY cannot run inside a transaction block`, conferido no `sl_integ_test`). Não há como mudar o prazo só para ele. Ficam o procedimento (o horário, o `pg_stat_activity`) e as duas conferências.

### D2. A migração principal pegava as travas aos poucos (média)

- No topo, `SET LOCAL lock_timeout = '3s'` e uma conferência de que o `SET LOCAL` ainda vale no comando seguinte (a migração roda numa transação só; se o Prisma mudasse isso, ela falharia antes de mexer em qualquer coisa).
- Um `LOCK TABLE` de todas as tabelas de rede, de `platform_events` e de `tenants`, nessa ordem, `ACCESS EXCLUSIVE`, antes de qualquer outra coisa. `tenants` vem por último: toda gravação da API chega a ela por último (a chave estrangeira), e pegá-la primeiro abriria a porta ao impasse com uma transação que já segura a tabela de baixo. Ou a migração pega tudo em poucos segundos, ou falha sem mudar nada e sem segurar a API por mais de 3 s.
- O comentário da migração e o README dizem o que ela trava e por quanto tempo (cerca de 1 s com as travas pegas).

### D3. O tempo do deploy não estava medido (média)

- **O gate não espera por padrão** (`DEPLOY_GATE_WAIT_MINUTES` = 0). A sugestão de até 2 minutos saiu do README.
- **A medida:** num banco local com as 72 migrações anteriores aplicadas e as tabelas quase vazias (como a produção de hoje: uma rede, o administrador e o catálogo), as 64 migrações do encerramento levaram **0,2 s** (a mais longa, a principal, 0,06 s), sem ninguém usando o banco. O tempo real é o das esperas pelas travas: no máximo 3 s na principal e 15 s em cada índice, ou a falha.
- **Para o dono (o Coolify é dele):** no deploy desta versão, aumentar o início do health check (por exemplo, para 600 s) e voltar depois. É a folga para um índice esperar uma transação curta sem o container ser derrubado no meio (um índice interrompido fica inválido). Está no README de produção e no DEVELOPMENT_STATUS.

### D4. O `migrate resolve` (baixa)

O README ganhou "Migração que falhou (P3009)": conferir se o índice da migração existe e se está válido. Se não existe (ou é a migração principal, ou uma de conferência): `--rolled-back`. Se existe inválido: `DROP INDEX CONCURRENTLY` e `--rolled-back`. Se existe válido: `--applied`.

### D5. O `lock_timeout` de 2 s valia para a transação inteira do webhook (baixa)

`SET LOCAL lock_timeout TO DEFAULT` logo depois do `FOR SHARE`: o prazo curto vale só para a trava da linha da rede.

### D6. A queda da conexão da trava (baixa)

As conexões das travas têm um ouvinte de erro (a queda não derruba o processo com um erro solto) e keepalive do TCP. O deploy-gate espera as migrações terminarem mesmo se a conexão da trava cair (elas têm a conexão delas) e avisa no log.

### D7. A corrida da escolha de rede (baixa)

Se o lacre de uma rede começa entre a leitura das redes possíveis e o registro da escolha, e sobra uma, a pessoa entra nela (`enter`), em vez de receber a recusa.

### D8. O login e a redefinição esperam a trava da linha da rede (baixa)

Registrado no ADR: é o preço de a fase ser lida na transação que grava; os comandos que travam a linha de uma rede que opera são curtos.

### D9. O texto da trava compartilhada (baixa)

O código: a trava compartilhada da plataforma é da exportação, do encerramento (o começo, o lacre, a reabertura) e da eliminação; a reativação e o adendo são transações curtas e não a seguram (eles seguram a trava da rede). O README, o ADR §6 e a ajuda do `platform` passaram a dizer isso.

### D10. O começo do encerramento sem confirmação (baixa)

`tenant-close --start` exige `--confirm <rede>`, como a eliminação. A conferência fica no comando (`platform.ts`), não na função `startClosing`, que os testes chamam direto; a função continua recusando a rede que não está ativa ou suspensa.

### D11. O guardado que falha não aparecia (baixa)

`platform tenants` mostra, por rede, as oposições guardadas que falharam e seguram a fila de mensagens da rede reativada, e os outros guardados que pararam depois de 5 tentativas (`listTenants`, `heldFailing`). O código do erro fica em `held_message_events.last_error_code`.

### E4. A entrega do adendo (baixa)

- `--delivered <id> --sha256 <o que a rede calculou>`: o SHA-256 informado precisa ser o do adendo gerado (sem distinguir maiúsculas); outro recusa ("a rede recebeu outro arquivo").
- Ficam só as iniciais de quem recebeu (`receivedBy`).
- O arquivo é gravado antes do registro no banco, dentro da transação: sem arquivo, nada é registrado.
- Sem telefone no adendo: o da ficha pode não ser o que respondeu. A pessoa vai pelo id e pelo nome; a mensagem e a resposta, pelos ids.
- As oposições que estavam no retrato da exportação final (no arquivo) não entram no adendo nem contam como pendentes.

### E5. A conferência antes da eliminação no prazo padrão de 15 s (baixa)

A conferência sem `--confirm` e o pré-teste do `--confirm` rodam com o prazo longo (`limitTransaction`, 60 minutos), com o prazo de cada consulta, e o prazo vencido ou a disputa viram recusa com explicação.

### E6. O `startPurge` com a eliminação já começada (baixa)

O começo recusa, com explicação, quando outra execução já gravou o começo depois da conferência sem trava desta ("rode o mesmo comando para continuar"). Sem a exportação de referência, recusa em vez do `TypeError`.

### E7. A trava numa conexão parada (baixa)

`assertHeld` confere a conexão da trava (uma consulta); a eliminação chama antes do começo, antes de cada etapa e antes do fim, e para com `PlatformLockLostError` se a conexão caiu. Com keepalive, uma conexão morta aparece em segundos.

### E8. Os lotes e o limite (baixa)

- **Em ordem de `(tenant_id, id)`**, cada lote começando onde o anterior parou, nas tabelas com `id` uuid: as linhas apagadas não são lidas de novo. Uma passada vai até o fim; as linhas apontadas por outras da mesma tabela ficam para a passada seguinte, e a etapa para quando uma passada não apaga nada. As tabelas sem `id` uuid continuam no lote de antes.
- **Um `DELETE … WHERE tenant_id = $1` de segurança** fecha cada etapa de uma tabela só (o que os lotes não alcançaram, como linhas que se apontam em ciclo; as chaves são conferidas no fim do comando). O normal é não sobrar nada.
- **O limite dos ciclos passou a ser a fila de gatilhos:** cada linha apagada de uma tabela apontada põe na fila, até o fim do comando, um evento por chave estrangeira que aponta para a tabela dela (cerca de 16 bytes cada, em memória do processo do banco). A conferência calcula os eventos do maior ciclo (`cycleTriggerEvents`, as linhas vezes as chaves) e recusa acima de 10 milhões (cerca de 160 MB). É uma estimativa pelo tamanho do evento no PostgreSQL, não uma medida de memória. O ensaio sintético não gera vendas: 22 eventos com 5 mil e com 100 mil pessoas. O ensaio da cópia da maior rede real mede o de verdade.

### E9. Os testes que faltavam

| Teste | Onde |
|---|---|
| A segunda eliminação que começa depois do commit da primeira | `tenant-purge` ("o SAIR guardado durante o começo…", E6) |
| O pedido que passou antes da marca e grava depois do retrato | `tenant-purge` ("o pedido que passou antes da marca…") |
| O `statement_timeout` num DELETE (uma linha travada por outra transação) | `tenant-purge` ("o prazo vencido e a conexão caída…") |
| A conexão da trava caindo | `tenant-purge` (idem: o comando para antes da etapa) |
| O GET que grava (o download) na lista das rotas abertas | `tenant-closing` (a lista fechada, de qualquer método: 23 rotas) |
| O adendo substituído | `tenant-purge` (B1) |
| O SAIR depois da confirmação | `tenant-purge` (B1) |
| Desfazer o lacre de uma rede suspensa | `tenant-purge` (E2) |
| A impressão depois de uma mudança das listas | `tenant-purge` (B2) |

## O `develop` de 03/12 e a rede congelada

O `develop` trouxe o `GET /dose-entitlements?entitlementId=…` (a dose de outra unidade) e os responsáveis em `GET /applications/options`. As duas são rotas comuns, sem `@AllowWhileClosing`: o guard recusa a rede em encerramento (`access.forbidden`) e a lacrando antes de gravar qualquer coisa, e a lista fechada das rotas abertas não mudou com elas. O teste do encerramento chama as duas com a rede em encerramento e confere a recusa. Nenhuma das duas grava. O conflito do merge foi só no `DEVELOPMENT_STATUS.md` (as duas partes ficaram).

## Decisões tomadas

1. **A conferência da eliminação é do texto das colunas gravadas, e não da estrutura de hoje.** O alargamento de tipo passa porque o texto é o mesmo; uma mudança que altera o texto (um `timestamp` que vira `timestamptz`) recusa, porque não dá para provar que o dado é o mesmo. Coluna sumida recusa, e o caminho é reabrir o encerramento.
2. **As migrações de dados filtram as redes que operam**, com um teste que lê as migrações. É mais simples e mais seguro que tentar aceitar, na eliminação, mudanças feitas por migração.
3. **As oposições que estavam no retrato ficam fora do adendo** (`heldOptOuts` na impressão): elas estão no arquivo entregue.
4. **A reabertura é um modo do `tenant-close`**, e não da reativação: ela continua no encerramento, e a reativação continua sendo sair dele.
5. **A contagem do webhook ignorado vai por uma função do dono**, com as condições dentro dela, em vez de dar ao `sl_app` permissão na auditoria da plataforma.
6. **A migração principal pega todas as travas de uma vez, com 3 s**, em vez de ser dividida por grupo de tabelas: dividida, uma falha no meio deixaria parte das tabelas com as políticas e parte sem, e cada parte travaria de novo.
7. **O gate sem espera**: com a medida de 0,2 s, a espera não ajuda e só gasta o health check.
8. **O limite dos ciclos pela fila de gatilhos**, que é o que de fato estoura, e não pelo número de linhas.

## Ensaio

`tenant-purge-ensaio.e2e.test.ts`, no `sl_integ_test`, no Mac de desenvolvimento, em 03/12/2026:

| Pessoas por rede | Impressão (retrato) | Lacre | Conferência sem `--confirm` | Eliminação | Etapas mais lentas |
|---|---|---|---|---|---|
| 5.000 | 0,4 s | 0,4 s | 0,4 s | 2,5 s | `users` 0,6 s; `application_screening_answers` 0,5 s |
| 100.000 | 5,3 s | 5,3 s | 5,6 s | 33 s | `users` 14 s; `patients` 7,3 s; `application_screening_answers` 5,8 s |

A eliminação com 100 mil pessoas passou de 31 s para 33 s: o começo agora refaz a impressão (cerca de 5 s), e os lotes em ordem do `id` compensam parte disso.

## O que ficou pendente

- Uma revisão independente desta versão antes da junção.
- O ensaio numa cópia restaurada da maior rede real, fora da produção, antes do primeiro uso (ele mede também a fila de gatilhos do ciclo das vendas).
- O aviso da rede em encerramento na tela (tarefa futura do Codex).
- O `lock_timeout` do `sl_app`, com análise própria.
- No deploy desta versão: o dono aumenta o início do health check no Coolify e confere o `pg_stat_activity` antes.

## Verificação

`bash ferramentas/verificar.sh` na worktree, em 03/12/2026, sobre o commit `c71d270` (com o `develop` de 03/12 juntado), com o `sl_integ_test` recriado antes (as 136 migrações aplicadas do zero pelo `prisma migrate deploy`) e o web na porta 3191:

- contratos: 18 arquivos, 292 testes;
- web: 162 arquivos, 2.931 testes;
- API: 139 arquivos (5 pulados), 1.508 testes (30 pulados);
- contrato OpenAPI em dia (sem mudança);
- scope guard sem restrição (a branch não é do Codex);
- gitleaks sem vazamento;
- auditoria das dependências de produção: 1 vulnerabilidade baixa (e 1 ignorada pela configuração), abaixo do limite do comando;
- Playwright: 280 testes passando.

Terminou com "Tudo certo." na primeira rodada. O ensaio grande (100 mil pessoas) rodou à parte, fora da suíte.
