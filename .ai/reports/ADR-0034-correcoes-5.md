# ADR-0034: correções da quarta revisão (quinta versão, 03/12/2026)

Os achados de `.ai/reports/ADR-0034-revisao-4.md` (quarta revisão independente, três revisores, só leitura), um por um: o que foi feito (ou por que ficou como está), onde e o teste que cobre. Nenhum revisor achou caminho que apague dado de outra rede nem que deixe o `sl_app` ligar o modo de eliminação. A branch `feature/claude-m15-eliminacao-da-rede` continua **sem junção e sem publicação**.

## O que mudou, em uma página

1. **O login não acha mais a rede lacrada (C1).** A busca do login (`auth_find_users_by_email`) ignora a rede lacrando, lacrada, em eliminação ou eliminada. A escolha de rede só oferece a rede que pode receber a conta (a em encerramento, só a quem tem `admin.data.export`); sobrando uma, a pessoa entra direto nela. Nada é gravado na rede que não pode receber.
2. **O lacre em três tempos (C2, C3, C4, B5).**
   - A **marca de "lacrando"** (`tenants.sealing_started_at`), numa transação curta READ COMMITTED, com as sessões derrubadas ali. O login, o guard, a exportação, a redefinição de senha e o `admin:recover` recusam a rede lacrando.
   - A **comparação** em REPEATABLE READ, sem trava nenhuma.
   - A **trava da linha só no fim** (`FOR NO KEY UPDATE NOWAIT`): se a linha mudou depois do retrato, o banco recusa (40001) e nada é gravado. `closed_at` vem do relógio do banco, no fim.
3. **Os índices em migrações próprias, com CONCURRENTLY (A1).** A migração principal ficou só de metadados. O README de produção explica o horário, a conferência do `pg_stat_activity` e o índice inválido.
4. **O guardado do webhook fora da reserva da fila, um evento por transação (A2).** O erro fica registrado no evento, e a rodada segue. A resposta do WhatsApp passou a ser única por rede.
5. **O adendo das oposições (B1).** O SAIR guardado depois da exportação final vai à rede num ZIP cifrado, e a eliminação exige a confirmação do recebimento.
6. **A eliminação confere a impressão de novo no começo (B2)**, grava a prova da entrega (B3), tem `purge_eligible_at` no banco (B6), apaga em lotes fora dos ciclos (C10) e roda com uma trava por rede (C7).

Os arquivos principais:
- `apps/api/prisma/migrations/20261202110000_m15_encerramento_e_eliminacao/migration.sql`, mais 61 migrações de um comando só (`20261202120001` a `20261202120061`);
- `apps/api/src/modules/auth/auth.service.ts` e `password-reset.service.ts`;
- `apps/api/src/core/auth/session.guard.ts` e `apps/api/src/core/tenancy/tenant-active.ts`;
- `apps/api/src/modules/messaging/inbound-messages.service.ts` e `message-queue.service.ts`;
- `apps/api/src/scripts/platform/tenant-close.ts`, `tenant-purge.ts`, `tenant-addendum.ts` (novo), `platform-ops.ts`, `platform-lock.ts`, `platform-errors.ts` (novo), `db-limits.ts`;
- `apps/api/src/scripts/deploy-gate.ts`, `apps/api/src/scripts/platform.ts`;
- `infra/production/README.md`.

## Os achados

| # | Gravidade | Situação | Onde | Teste |
|---|---|---|---|---|
| C1 | **alta** | Resolvido | migração (`auth_find_users_by_email`), `auth.service.ts` (`choosable`, `choiceOptions`, `enter`), `tenant-purge.ts` (`CLOSE_GRACE_MINUTES`) | `same-email` (C1 e C8); `tenant-closing` (login durante o lacre) |
| C2 | média | Resolvido (sem `lock_timeout` global no `sl_app`; ver abaixo) | `tenant-close.ts` (`compareAndSeal`), `inbound-messages.service.ts` (`lockedPhase`) | `tenant-closing` (webhook durante o lacre); `tenant-purge` (lacre contra reativação) |
| C3 | média | Resolvido | `tenant-close.ts` (`markSealing`), `session.guard.ts`, `auth.service.ts`, `tenant-exports.service.ts`, `password-reset.service.ts`, `run-recovery.ts` | `tenant-closing` (lacrando: sessão, login, exportação, webhook); `password-reset` (encerramento e lacre) |
| C4 | média | Resolvido | `tenant-close.ts` (sessões na marca), `session.guard.ts` (recusa antes de gravar) | `tenant-closing` (o lacre fecha com a sessão aberta antes) |
| A1 | média | Resolvido | 58 migrações `*_m15_indice_*`, migração principal só de metadados, `infra/production/README.md`, `schema.prisma` | `tenant-purge` (lista e estrutura); `tenant-purge-ensaio`; a verificação aplica as 62 migrações |
| A2 | média | Resolvido, com o problema antigo do `develop` | `inbound-messages.service.ts` (`applyHeld`), `message-queue.service.ts` (`runOnce`), migrações `…059` a `…061` | `tenant-closing` (A2); `tenant-purge` (resposta única por rede) |
| A3 | média/baixa | Resolvido | `deploy-gate.ts`, `platform-lock.ts`, `platform-errors.ts`, README de produção | `platform-lock` (as vezes, a trava por rede, o banco fora do ar) |
| B1 | média | Resolvido (decisão do Claude) | `tenant-addendum.ts`, `tenant-purge.ts` (`opt_outs_not_delivered`), `platform.ts` | `tenant-purge` (adendo, B1) |
| B2 | baixa | Resolvido | `tenant-purge.ts` (`startPurge`), `fingerprint.ts` (`allowNewColumns`) | `tenant-purge` (B2) |
| B3 | baixa | Resolvido | `tenant-close.ts` (`deliveryProof`), `tenant-purge.ts` | `tenant-purge` (o lacre) |
| B4 / C6 | baixa | Resolvido | `tenant-close.ts` (`inFlightWork`), `run-export.ts` | `tenant-purge` (o lacre espera o envio em andamento) |
| B5 | baixa | Resolvido | `tenant-close.ts`, `tenant-purge.ts` (`CLOSE_GRACE_MINUTES`) | `tenant-purge` (recusas da eliminação) |
| B6 | baixa | Resolvido | migração (`purge_eligible_at`, `tenants_purge_check`, `tenant_purge_target`), `tenant-purge.ts` | `tenant-purge` (B2; eliminação contra reativação) |
| B7 | baixa (teste) | Resolvido | — | `tenant-purge` (interrupção: `sl_app`, SECURITY DEFINER, `SET ROLE`) |
| B8 | nota | Resolvido | `tenant-purge.ts` (`finishPurge`) | `tenant-purge` (interrupção e retomada) |
| C5 | baixa | Resolvido em parte (justificado) | `catalog-import-vaccines.ts`, `patients-import.ts` | — (ver abaixo) |
| C7 | baixa | Resolvido | `platform-ops.ts`, `tenant-close.ts`, `tenant-purge.ts`, `platform-lock.ts` (`acquireTenantLock`), `platform.ts`, `db-limits.ts` | `platform-lock` (C7); `tenant-purge` (as corridas) |
| C8 | baixa | Resolvido | `tenant-close.ts` (`startClosing`), `platform-ops.ts` (`reactivateTenant`) | `same-email` (cancelar devolve a suspensão) |
| C9 | baixa | Resolvido | `platform-ops.ts` (`reactivateTenant`) | `tenant-purge` (o seed e a reativação) |
| C10 | baixa | Resolvido | `tenant-purge.ts` (`BATCH_ROWS`, `MAX_CYCLE_ROWS`) | `tenant-purge` (interrupção, prazo); `tenant-purge-ensaio` |
| C11 | testes | Resolvido | — | `tenant-purge` (corridas; prazo e conexão caída); `tenant-closing` (rotas, lacrando); `password-reset`; `platform-lock` |
| A4 | baixa | Registrado no ADR | `inbound-messages.service.ts` | — |
| A5 | baixa | Registrado no ADR e no `schema.prisma` | `schema.prisma` | — |
| A6 | baixa | Resolvido | — | `tenant-purge` (lista: as colunas do `sl_app` em `tenant_exports`) |
| A7 | baixa | Resolvido | migração (`WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)`) | `tenant-purge` (lista: a definição de cada gatilho) |
| A8 | informativo | Registrado no ADR | — | `tenant-export` (o arquivo) |

### C1. O login em outra rede gravava na rede lacrada (alta)

- **A busca.** `auth_find_users_by_email` junta `tenants` e ignora a rede com `sealing_started_at`, `closed_at`, `purge_started_at` ou `purged_at`. A conta da rede lacrada não entra na tentativa: nem a senha conferida, nem a falha, nem o bloqueio por tentativas gravam nada lá.
- **A escolha.** Antes de gravar, `choosable` lê a fase de cada rede da senha (só leitura) e deixa só a ativa, a suspensa (que recusa depois da escolha, como antes) e a em encerramento para quem tem `admin.data.export`. Sobrando uma, a pessoa entra direto nela. Sobrando mais de uma, `choiceOptions` confere de novo com a linha travada (`FOR SHARE`) e só então grava `auth.password_verified`. O cookie da escolha leva só as redes oferecidas. Se o lacre começou entre as duas leituras e sobrou uma só, a resposta é a recusa do encerramento, e a próxima tentativa entra direto.
- **A entrada** (`enter`) relê a fase na transação que grava a sessão, com a linha travada, e recusa sem auditoria a rede lacrando, lacrada ou em eliminação.
- **A eliminação.** `ALLOWED_AFTER_CLOSE` saiu. Depois do lacre, só as ações de `ALLOWED_AFTER_EXPORT` passam, e só até 10 minutos depois de `closed_at` (B5). Qualquer outra recusa.
- **Testes.** `same-email.e2e.test.ts`: com a mesma senha em A e B, B em encerramento (a conta lá é da recepção) e depois lacrando, a senha entra direto em A e nada muda em B (auditoria, sessões, tentativas da conta). A senha errada conta só em A e C, e a busca não acha a conta de B. `tenant-closing.e2e.test.ts`: durante o lacre, o login do administrador recebe `auth.invalid_credentials`.

### C2. O lacre segurava a linha da rede durante a comparação (média)

- **O lacre** compara sem trava e trava a linha só no fim, com `NOWAIT`. Em REPEATABLE READ, travar a linha que mudou depois do retrato dá 40001: a reativação no meio faz o lacre recusar sem gravar nada (`tenant-purge`, "as corridas").
- **O webhook** (`lockedPhase`) lê a fase primeiro sem trava. A rede congelada guarda sem travar nada. Na rede que opera, a trava `FOR SHARE` espera no máximo 2 s (`lock_timeout` local); sem ela, o erro devolve 500 e o WhatsApp tenta de novo.
- **O começo da eliminação** trava com `FOR NO KEY UPDATE NOWAIT`. Ele segura a linha da rede **lacrada** durante a conferência da impressão (B2), e nenhum caminho da API trava a linha de uma rede lacrada: o login não a acha, as sessões caíram, a redefinição recusa a rede suspensa antes da transação, e o webhook não trava a rede congelada.
- **Sem `lock_timeout` global no `sl_app`.** Os comandos que seguravam a linha de uma rede que opera por minutos não seguram mais: o começo do encerramento, a marca do lacre e a reativação são transações curtas, e o fim do lacre não espera. Um `lock_timeout` no papel mudaria todos os módulos: os livros-razão (estoque, caixa, financeiro) serializam com `FOR UPDATE` em linhas disputadas e passariam a falhar sob carga em vez de esperar. Isso pede uma análise própria e fica fora desta entrega (registrado no ADR).

### C3. Um acesso permitido durante o lacre travava a eliminação (média)

- **A marca de "lacrando"** (`markSealing`): UPDATE `sealing_started_at = clock_timestamp()` numa transação curta, com `lock_timeout` de 5 s, e as sessões derrubadas na mesma transação. O UPDATE espera quem trava a linha com `FOR SHARE` (as gravações em curso), e as seguintes enxergam a marca.
- **Quem recusa a rede lacrando**, na transação que grava: o guard (antes de gravar, C4), o `enter` do login, a escolha de rede, o pedido, o cancelamento e a confirmação da exportação (`requireWritable`), a redefinição de senha (`acceptsReset`), o `admin:recover` (`lockedTenantPhase`), a geração da exportação e a busca do login.
- **O logout** não relê a fase. Ele só grava se a sessão ainda está aberta, e a marca derruba todas as sessões na mesma transação: um logout que pegou a sessão antes termina antes da marca (a marca espera a linha da sessão), e um depois não acha sessão aberta.
- **`closed_at`** vem do relógio do banco no fim do lacre (`clock_timestamp()`), e não do relógio do processo no começo do comando.
- **Se o lacre não fechar** (mudou, falta um passo, erro), a marca sai (`clearSealing`), e a rede volta ao encerramento, com o login de quem baixa. Se o comando morrer no meio, a marca fica: o mesmo comando ou a reativação a resolve.
- **O login na rede em encerramento** ficou só para quem tem `admin.data.export`, no login, na escolha e no guard.
- **Testes.** `tenant-closing`: no gancho entre a marca e a comparação, a sessão aberta antes recebe 401, o login recebe `auth.invalid_credentials`, a geração da exportação recusa, o webhook guarda, e não sobra sessão aberta. O lacre fecha depois disso. A recepção é recusada no encerramento sem registro. `password-reset`: no encerramento, a recepção não recebe o link e o link de antes deixa de valer; o administrador recebe e usa. Lacrando, ninguém recebe, nenhum link vale e nada é gravado.

### C4. O lacre falhava com 40001 quando uma sessão era tocada (média)

- As sessões caem na marca, fora do REPEATABLE READ (C3).
- O guard recusa a rede lacrando e a em encerramento (fora das rotas abertas ou sem a permissão) **antes** de tocar a sessão ou rebaixar o MFA.
- **Teste.** `tenant-closing`: o administrador estava com a sessão aberta quando o lacre começou, e o lacre fecha.

### A1. A migração travava o sistema enquanto rodava (média)

- **Os 58 índices** das chaves estrangeiras (49 das tabelas grandes e 9 dos ciclos) estão em 58 migrações `20261202120001…058_m15_indice_*`, uma por arquivo, cada uma com um só `CREATE INDEX CONCURRENTLY IF NOT EXISTS`. O Prisma roda o arquivo de um comando só fora de transação; o índice é construído sem travar as gravações.
- **A migração principal** ficou só de metadados: as colunas e as restrições de `tenants`, as funções, `held_message_events`, as políticas e os gatilhos. Ela ainda pega, por instantes, a trava de cada tabela de rede (CREATE POLICY e CREATE TRIGGER). Se esbarrar numa transação longa, falha inteira em 15 s (o `lock_timeout` do dono) e nada fica pela metade.
- **O README de produção** ganhou "Migrações, o deploy-gate e as transações longas": publicar fora do atendimento e longe do `pg_dump`, a consulta do `pg_stat_activity` como superusuário, e o índice inválido (`DROP INDEX CONCURRENTLY` antes do `migrate resolve --rolled-back`, porque o `IF NOT EXISTS` pularia o índice inválido).
- **Por que não conferir o `pg_stat_activity` no deploy-gate:** o `sl_owner` não vê as consultas dos outros papéis (só um superusuário ou `pg_read_all_stats`), e dar esse papel ao dono para isso ampliaria o que ele lê. A conferência fica no procedimento, feita como superusuário.

### A2. O guardado dentro da reserva da fila de mensagens (média)

- `runOnce` isola cada rede num `try/catch`: o erro de uma não para as outras nem a rodada seguinte.
- `applyHeld` roda antes da reserva (`claim`), em lotes de 50, **um evento por transação**, cada uma conferindo de novo que a rede opera. O evento que falha fica, com `attempts` e `last_error_code`, e a rodada segue.
- A situação e as respostas de confirmar e remarcar param depois de 5 tentativas: ficam registradas e deixam de impedir o envio. **A oposição (SAIR) é tentada em toda rodada**, com o erro no registro, e nada sai para a rede antes dela.
- O repetido é conferido por rede: o `seen` do `applyReply` roda dentro da transação da rede (RLS).
- **O problema antigo do `develop`:** o índice único global `(kind, provider_message_id)` recusava o SAIR digitado que bate nos envios de duas redes, e a oposição não entrava na segunda. Agora são dois índices, criados com CONCURRENTLY antes de apagar o antigo (migrações `…059` a `…061`): o envio continua único no sistema todo, e a resposta é única por rede.
- **Testes.** `tenant-closing` (A2): a situação e a oposição falhando contam as tentativas e o código, a fila não reserva enquanto houver guardado por aplicar, a situação para depois de 5 tentativas, a oposição continua; quando ela entra, a fila volta a reservar. Uma rede cujo guardado quebra a rodada não impede a próxima. `tenant-purge`: a mesma resposta em duas redes entra nas duas; na mesma rede, o banco recusa.

### A3. A espera do deploy-gate maior que a do health check (média/baixa)

- `DEPLOY_GATE_WAIT_MINUTES` com padrão **1 minuto** (aceita 0). O health check do Coolify desiste em cerca de 165 s.
- `connectionTimeoutMillis` de 10 s no `pg.Client` das travas.
- `PlatformRefusedError` num módulo pequeno (`platform-errors.ts`): o deploy-gate carrega só `platform-lock.ts`.
- O README de produção explica o gate, a saída 75 e a variável.
- **Teste.** `platform-lock`: um endereço sem servidor recusa em segundos.

### B1. O SAIR guardado depois do retrato sumia com a eliminação (média)

A decisão do Claude, como pedida:
- `platform tenant-addendum --slug <rede> --output <arquivo.zip>` gera um ZIP cifrado (AES-256, como a exportação) com `LEIA-ME.txt` e `oposicoes.csv` (`pessoa_id;nome;telefone;recebido_em;mensagem_id;resposta_whatsapp`; o telefone mascarado, "(82) *****-1122"). Só as oposições guardadas e ainda não entregues. A senha aparece uma vez. O arquivo é gravado com permissão 0600 e sem sobrescrever. `tenant.addendum_generated` guarda o SHA-256, o tamanho e o número de oposições.
- `platform tenant-addendum --slug <rede> --delivered <id> --received-by "<quem recebeu>"` registra a confirmação (`tenant.addendum_delivered`: quem confirmou, quando, o SHA-256). Um adendo substituído por um mais novo não é aceito.
- A eliminação recusa (`opt_outs_not_delivered`) enquanto houver oposição guardada sem adendo confirmado. A conferência lista os guardados por tipo (`held`), e os outros tipos somem com a rede.
- Só para a rede lacrada: antes disso, a oposição entra no sistema da rede (ou volta na reativação).
- **Teste.** `tenant-purge` (B1): a eliminação recusa; o adendo decifra, tem a pessoa e a mensagem; a confirmação libera a eliminação.

### B2. Depois do lacre, a eliminação só conferia contagens e ações (baixa)

`startPurge` refaz a comparação da impressão contra `tenant_exports.fingerprint`, com a linha da rede travada. Coluna nova não recusa (`allowNewColumns`: um deploy pode ter acrescentado uma); coluna sumida, tipo trocado ou resumo diferente recusa. **Teste:** `tenant-purge` (B2), com um UPDATE sem auditoria que não muda a contagem.

### B3. A prova da entrega sumia com a eliminação (baixa)

`tenant.closed` e `tenant.purge_started` (auditoria da plataforma, que a eliminação não apaga) guardam `deliveredBy` (as iniciais de quem confirmou), o número de downloads e os ids das auditorias do download e da entrega. **Teste:** `tenant-purge` (o lacre).

### B4 e C6. O envio preso em "processamento" (baixa)

A exportação final e o lacre recusam qualquer NFS-e ou registro da RNDS em `processing`, de qualquer idade. A mensagem diz que o envio preso há mais de 10 minutos não termina sozinho: cancele o encerramento (`tenant-reactivate`), deixe a fila resolver e recomece. **Teste:** `tenant-purge` (o lacre espera o envio em andamento, com uma RNDS presa).

### B5. Um acesso aceito durante o lacre bloqueava a eliminação para sempre (baixa)

As sessões caem na marca, antes da comparação. O login já não acha a rede lacrando. As ações de `ALLOWED_AFTER_EXPORT` passam até 10 minutos depois de `closed_at` (`CLOSE_GRACE_MINUTES`), pela hora do registro e pela hora do id: um pedido que passou pela porta antes da marca pode terminar logo depois. **Teste:** `tenant-purge` (o download 1 minuto depois passa; uma falha de login 20 minutos depois e uma ação fiscal recusam).

### B6. `tenant_purge_target()` confiava só em `purge_started_at` (baixa)

- O lacre grava `purge_eligible_at`. O banco exige `purge_started_at >= purge_eligible_at` (`tenants_purge_check`), e `tenant_purge_target()` também confere.
- `startPurge` grava com UPDATE condicionado (`purge_started_at IS NULL AND closed_at IS NOT NULL AND purge_eligible_at <= agora`) e recusa quando ele muda 0 linhas.
- **Teste:** `tenant-purge` (B2: o banco recusa começar antes do prazo, mesmo por fora do comando; as corridas: a reativação entre a conferência e o começo faz a eliminação recusar).

### B7. A prova de que só o comando do dono apaga (baixa, teste)

Com `app.purge_tenant_id` da rede que está DE FATO em eliminação: o `sl_app`, uma função SECURITY DEFINER do `sl_app` chamada por ele e o `sl_owner` com `SET LOCAL ROLE sl_app` não apagam nada. **Teste:** `tenant-purge` (interrupção).

### B8. Os logins errados no fim da eliminação (nota)

`finishPurge` trava a linha da rede com `FOR UPDATE` antes da varredura final: uma gravação nova que aponta para a rede espera o fim. Com a busca do login ignorando a rede (C1), nada novo chega.

### C5. As cargas pela linha de comando (baixa)

- `catalog-import-vaccines.ts` relê a fase com a linha travada (`lockedTenantPhase`) na transação que grava. Na rede congelada, nada é gravado.
- `patients-import.ts` confere a fase antes de cada linha, depois da confirmação no terminal (`shouldStop`), e para a carga.
- **Por que não `FOR SHARE` em cada linha da carga de pacientes:** a gravação de cada linha passa pelo `PatientsService` da API, que serve as telas; mudar a transação dele muda o cadastro de todas as redes. A janela que sobra é de uma linha, gravada no instante do começo do encerramento. Essa linha entra na exportação final, que só sai 5 minutos depois do começo. Nada fica fora do arquivo.

### C7. Comandos simultâneos (baixa)

- A reativação grava com UPDATE condicionado ao estado lido (a fase, a hora do começo, o lacre) e recusa quando nada muda. O lacre, a marca e o começo da eliminação também.
- As linhas do UPDATE são conferidas: duas eliminações juntas, uma elimina e a outra recusa sem apagar nada.
- Os eventos da plataforma estão dentro das transações.
- `acquireTenantLock`: uma trava consultiva por rede, sem esperar, em `tenant-close`, `tenant-purge`, `tenant-reactivate` e `tenant-addendum`.
- O `lock_timeout` e a disputa pela linha (55P03, 40001, 40P01) viram mensagem clara (`isContention`).
- **Testes.** `platform-lock` (C7) e `tenant-purge` (as corridas).

### C8. Cancelar o encerramento de uma rede suspensa a deixava ativa (baixa)

O começo guarda a suspensão anterior (`pre_closing_suspended_at`, `pre_closing_suspend_reason`; o banco exige os dois juntos). A reativação antes do lacre devolve a rede suspensa, com a data e o motivo de antes. **Teste:** `same-email`.

### C9. O seed e a reativação podiam deixar um código de fora (baixa)

A reativação pega a mesma trava consultiva do seed (`sl:seed-permissions`) e concede os códigos introduzidos desde o começo do encerramento menos 10 minutos. **Teste:** `tenant-purge` (o seed pula a rede; a reativação concede). A disputa da trava não tem teste próprio: é a mesma trava que já serializa o seed contra ele mesmo.

### C10. Uma etapa sem lotes podia passar do prazo depois do ponto sem volta (baixa)

- As etapas de uma tabela só apagam em lotes de 20 mil linhas, cada lote na transação dele, e as linhas apontadas por outras da mesma tabela ficam para os lotes seguintes.
- Os ciclos de chaves estrangeiras saem num só comando. No começo, a eliminação recusa (`cycle_too_large`) se um ciclo passa de 20 milhões de linhas da rede: o ensaio apagou cerca de 35 mil por segundo (uns 10 minutos), dentro do prazo de 60.

### C11. Os testes que faltavam

- Duas eliminações juntas; a eliminação contra a reativação; o lacre contra a reativação (`tenant-purge`, "as corridas"). Os ganchos rodam dentro da transação do comando, e o teste usa outro cliente do banco para a corrida (com o mesmo cliente, `runInTenantTransaction` reaproveitaria a transação aberta).
- O lacre contra o webhook, a sessão ativa e a exportação (`tenant-closing`, no gancho entre a marca e a comparação).
- O prazo vencido (P2028) e a conexão caída no meio de uma etapa: a etapa é desfeita, o que veio antes fica apagado, e o mesmo comando termina (`tenant-purge`).
- O `closeFlow` com `closed_at` do relógio do banco.
- A lista fechada das rotas `@AllowWhileClosing` que gravam (`tenant-closing`): 18 rotas, cada uma gravando só sessões, dispositivos confiáveis, MFA, links da redefinição, pedidos de exportação, colunas de acesso de `users` e ações de `ALLOWED_AFTER_EXPORT`.
- A redefinição de senha por e-mail na rede em encerramento e lacrando (`password-reset`).

### A4. O webhook trava a linha da rede em todo evento (baixa)

É necessário: o começo do encerramento precisa esperar a gravação em curso. O custo, registrado no ADR: uma leitura sem trava e, na rede que opera, um `FOR SHARE` na linha de `tenants` por evento. `FOR SHARE` não disputa com outros `FOR SHARE` nem com as chaves estrangeiras; disputa só com o UPDATE da linha (os comandos da plataforma e as configurações da rede), e espera no máximo 2 s.

### A5. Os índices fora do `schema.prisma` (baixa)

O Prisma não descreve índice parcial nem CONCURRENTLY. O comentário no `schema.prisma` avisa que os `*_purge_idx` e os dois índices únicos parciais de `outbound_message_events` existem só nas migrações, e que um `prisma migrate dev` que proponha apagá-los está errado. Registrado no ADR.

### A6. O SELECT por coluna em `tenant_exports` (baixa)

O teste da lista confere as colunas que o `sl_app` pode ler: todas menos `fingerprint`.

### A7. O gatilho com `IS DISTINCT FROM` ignorava `tenant_id` nulo (baixa)

A condição passou a `WHEN ((OLD.tenant_id = tenant_purge_target()) IS NOT TRUE)`: o gatilho dispara (e barra) sempre que a linha não é, comprovadamente, da rede em eliminação, inclusive com `tenant_id` nulo. O teste confere a definição de cada gatilho `_on_delete`.

### A8. A exportação comum ganhou um arquivo e colunas (informativo)

A exportação comum passou a ter `held_message_events.csv` (vazio na rede ativa) e as colunas novas de `tenants` (o começo, a marca, o lacre, a eliminação, a suspensão anterior). O repositório não tem CHANGELOG com o formato da exportação; o `LEIA-ME` do arquivo lista as tabelas a partir do catálogo, e o ADR registra a mudança.

## Decisões tomadas

1. **A oposição guardada vai à rede num adendo, e a eliminação espera a confirmação (B1).** A oposição é direito do titular (LGPD, art. 18, §2) e chega à controladora. Os outros guardados (a situação e as respostas de confirmar e remarcar) não mudam nada para quem recebeu a exportação, e somem.
2. **A busca do login, e não só a entrada, ignora a rede lacrada (C1).** Ignorar só na entrada ainda gravaria a senha conferida e as falhas na rede lacrada. Na busca, a conta simplesmente não existe para o login.
3. **A escolha só oferece a rede que pode receber a conta; sobrando uma, entra direto.** O contrato da escolha exige pelo menos duas redes, e oferecer uma rede que vai recusar grava registro nela.
4. **O lacre trava a linha só no fim (C2).** Em REPEATABLE READ, a trava no fim recusa sozinha a linha que mudou depois do retrato. Ninguém espera o lacre.
5. **Sem `lock_timeout` global no `sl_app`** (C2). Ver o C2.
6. **O prazo do Prisma vence antes do teto do banco.** O teste do prazo mostrou um defeito da quarta versão: o `transaction_timeout` do banco vinha antes do prazo do Prisma e derrubava a sessão. O temporizador do Prisma, depois, tentava o ROLLBACK numa conexão morta, e o erro escapava solto (num comando da plataforma, o processo cairia com o erro cru). Agora:
   - o `statement_timeout` de cada passo termina com folga antes do fim;
   - o prazo do Prisma vence em seguida, com a conexão livre (o passo seguinte recebe P2028);
   - o `transaction_timeout` fica como teto de reserva, metade da folga depois do prazo do Prisma (30 s nas transações longas).
7. **A trava da linha no começo da eliminação é `FOR NO KEY UPDATE NOWAIT`, e no fim `FOR UPDATE`.** No começo, não barra as chaves estrangeiras que apontam para a rede; no fim, faz uma gravação nova esperar a varredura.

## Ensaio

`tenant-purge-ensaio.e2e.test.ts`, no `sl_integ_test`, no Mac de desenvolvimento, em 03/12/2026 (com os lotes do C10):

| Pessoas por rede | Linhas da rede | Impressão (retrato) | Lacre | Eliminação | Etapas mais lentas |
|---|---|---|---|---|---|
| 5.000 | ~55 mil | 0,3 s | 0,4 s | 2,2 s | `users` 0,6 s; `application_screening_answers` 0,5 s |
| 100.000 | ~1,1 milhão | 5,3 s | 5,4 s | 31 s | `users` 13,7 s; `patients` 6,9 s; `application_screening_answers` 5,5 s |

Com 100 mil pessoas, a eliminação levou 31 s (26 s na quarta versão, numa transação por etapa). Os lotes custam pouco e deixam cada transação curta.

## O que ficou pendente

- Uma revisão independente desta versão antes da junção.
- O ensaio numa cópia restaurada da maior rede real, fora da produção, antes do primeiro uso.
- O aviso da rede em encerramento na tela (tarefa futura do Codex).
- O `lock_timeout` do `sl_app`, com análise própria (C2).
- A fila fiscal sem limite de tentativas.
- **Bancos locais.** Um banco de desenvolvimento com a versão anterior desta migração aplicada precisa do `db:reset:dev`.

## Verificação

`bash ferramentas/verificar.sh` na worktree, em 03/12/2026, sobre o commit `2d25cd8`, com o `sl_integ_test` recriado antes (as 134 migrações aplicadas do zero pelo `prisma migrate deploy`, inclusive as 61 de um comando só com CONCURRENTLY) e o web na porta 3191:

- contratos: 18 arquivos, 289 testes;
- web: 161 arquivos, 2.915 testes;
- API: 139 arquivos (5 pulados), 1.500 testes (30 pulados);
- contrato OpenAPI em dia (sem mudança);
- scope guard sem restrição (a branch não é do Codex);
- gitleaks sem vazamento;
- auditoria das dependências de produção: 1 vulnerabilidade baixa (e 1 ignorada pela configuração), abaixo do limite do comando;
- Playwright: 278 testes passando.

Terminou com "Tudo certo." na primeira rodada. Antes dela, o ensaio grande (100 mil pessoas) rodou à parte, fora da suíte.
