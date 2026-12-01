# ADR-0034 — Eliminação dos dados da rede encerrada (M15a, passo 3 do encerramento)

- **Status:** aceito (01/12/2026). Implementa a decisão **M15-6 A** do proprietário, de 01/12/2026: eliminar os dados
  30 dias depois da confirmação do recebimento da exportação.
- **Contexto:**
  - a análise do M15 (3.1) divide o encerramento da rede em três passos:
    1. a exportação completa para o administrador, que existe desde o ADR-0027;
    2. a suspensão, que existe desde o ADR-0026;
    3. a eliminação dos dados depois do prazo, que ainda faltava;
  - a rede é a controladora dos dados e guarda os registros de vacinação, por isso recebe a exportação antes. Os
    30 dias dão tempo de pedir a exportação de novo e seguem a minimização da LGPD;
  - eliminar é irreversível. Um dado que não está no arquivo entregue não pode sumir.

## Decisão

1. **Só por comando no servidor**, com o papel de migração, como os outros da plataforma:
   ```
   platform tenant-purge --slug <rede> --operator "<quem>"
   platform tenant-purge --slug <rede> --operator "<quem>" --confirm <rede>
   ```
   - Sem `--confirm`, o comando só confere. Ele mostra:
     - a situação da rede;
     - a exportação de referência;
     - a data a partir da qual a eliminação é permitida;
     - as mudanças depois do arquivo;
     - quantas linhas seriam eliminadas.
   - A conferência vai para a auditoria da plataforma (`tenant.purge_checked`, só com números e códigos).
   - Com `--confirm` e o identificador da rede repetido, o comando elimina.
   - Não há tela nem rota na API.
2. **Condições**, todas conferidas de novo dentro da transação, já com as travas:
   - **a rede está suspensa;**
   - **a última exportação entregue** (`delivered`) teve o recebimento confirmado há 30 dias ou mais
     (`PURGE_DAYS_AFTER_DELIVERY`);
   - **nenhuma exportação está pedida ou pronta para baixar.** Quando a rede pede de novo, a plataforma espera a entrega
     ou o vencimento, e a entrega nova reinicia o prazo;
   - **nada mudou depois do retrato do arquivo**, pela **impressão digital da exportação** (`fingerprint.ts`):
     - a exportação, no mesmo retrato REPEATABLE READ do arquivo, grava em `tenant_exports.fingerprint`, por tabela que
       sai nele, as colunas, a contagem e um resumo MD5 das linhas da rede (o MD5 de cada linha, em ordem). Só nomes,
       contagens e resumos: nada de dado da rede. O texto das linhas usa formatos fixos de data, hora, número e binário;
     - a eliminação refaz o resumo de cada tabela, com as colunas que existiam no arquivo (uma migração que acrescenta
       coluna não atrapalha), e recusa se uma linha mudou, apareceu ou sumiu, inclusive numa tabela nova. Pega qualquer
       gravação: tela, rotina, webhook ou comando, auditada ou não. Exemplos: a rotina que conclui o agendamento, a
       fila de mensagens e o XML da NFS-e buscado na Sefin;
     - ficam de fora só as tabelas e colunas que não saem no arquivo, as colunas de `users` que mudam com o acesso
       (último login, troca de senha, bloqueios do MFA) e a linha da rede em `tenants`, que muda com a suspensão e não é
       apagada;
     - **auditoria:** o resumo cobre as linhas de antes de 5 minutos antes do retrato, e os ids da janela vão na
       impressão. Uma linha nova depois disso só passa se for da entrega do arquivo ou da entrada e saída de quem confirma
       (`ALLOWED_AFTER_EXPORT`, lista fechada, sem prefixo). Uma consulta também recusa: o registro dela não está no
       arquivo. A janela pega a transação que começou antes do retrato e terminou depois dele;
     - exportação sem impressão (gerada antes deste ADR) não serve: a rede precisa de uma nova;
     - com mudança, a rede precisa de uma exportação nova, e o prazo conta de novo.

   Na recusa, o comando não trava as tabelas nem apaga nada.
3. **Como elimina.** Numa única transação, com o contexto da rede:
   1. trava a linha da rede (`FOR NO KEY UPDATE`, que não barra as chaves estrangeiras que apontam para ela) e todas as
      tabelas da rede em `ACCESS EXCLUSIVE`, com 10 s por trava e 60 s para o conjunto:
      - a lista vem do catálogo do banco: toda tabela com `tenant_id`, menos `platform_events`. Uma tabela nova entra
        sozinha;
      - se o sistema está em uso e as travas não vêm, ou há impasse com outra sessão, o comando recusa (pelos códigos
        55P03, 57014 e 40P01);
   2. confere as condições de novo, inclusive a impressão digital e se outra execução já eliminou a rede;
   3. só nesta transação, desliga o RLS forçado (`NO FORCE ROW LEVEL SECURITY`) e os gatilhos de usuário ligados.
      Entre eles, estão os de "só inclusão" da auditoria e dos livros-razão. O papel de migração é o dono das tabelas.
      As chaves estrangeiras continuam valendo. Cria também um índice temporário para cada chave estrangeira entre
      tabelas da rede que não tem índice (eram 301 de 430 em 01/12/2026): sem ele, a conferência de cada linha apagada
      leria a tabela inteira, e uma rede grande não terminaria;
   4. apaga as linhas da rede **num só comando**, um `DELETE` por tabela em CTEs:
      - as referências cruzadas com `RESTRICT` são conferidas no fim do comando, quando os dois lados já saíram. Existem
        ciclos, como recebimento e pedido de estoque, ou título e pagamento;
      - uma referência de fora da rede barra o comando inteiro;
   5. confere que não sobrou linha da rede;
   6. apaga os índices temporários, religa exatamente os mesmos gatilhos e o RLS forçado e confere o estado;
   7. grava `tenants.purged_at` e o evento `tenant.purged` na auditoria da plataforma. O evento leva o identificador, a
      exportação, as datas e os totais, sem dado de negócio.

   Qualquer falha desfaz tudo. O PostgreSQL desfaz o `ALTER TABLE` junto com o resto. Enquanto o comando roda, as outras
   sessões esperam e não veem nada pela metade. Por isso, **o comando roda fora do horário de atendimento**.
4. **O que fica:**
   - a linha da rede em `tenants`, só como registro: nome, identificador, as referências do contrato e as datas;
     - ela fica suspensa para sempre: a restrição `tenants_purged_check` recusa reativar no banco;
     - o identificador não é reaproveitado;
   - a auditoria da plataforma;
   - os HMACs das tentativas de login (`login_attempts`, global), que vencem pela limpeza de sempre.

   Os comandos da plataforma recusam a rede eliminada (`liveTenantBySlug`), e a lista mostra a data da eliminação.
5. **Cópias de segurança.** Os dados continuam nas cópias feitas antes, até elas vencerem. O comando pede um `pg_dump`
   do banco antes, para o caso de engano.

## Consequências

- Migrações:
  - `20261201140000_m15_eliminacao_da_rede`: `tenants.purged_at`, a restrição `tenants_purged_check` e as ações
    `tenant.purge_checked` e `tenant.purged` na auditoria da plataforma;
  - `20261201150000_m15_impressao_da_exportacao`: `tenant_exports.fingerprint`. O `sl_app` lê, mas não grava, pelo
    privilégio por coluna do ADR-0027, e a API não a mostra.
- A exportação fica um pouco mais longa: lê de novo cada tabela para o resumo, no mesmo retrato.
- Sem contrato novo, sem rota e sem tela. O web não muda.
- Testes em `test/platform/tenant-purge.e2e.test.ts`, com duas redes que têm linha em toda tabela de tenant (a base da
  matriz de RLS, agora em `test/support/full-tenant.ts`):
  - as recusas, sem apagar nada, inclusive a gravação sem auditoria e a consulta depois do arquivo;
  - a eliminação completa, sem tocar na outra rede;
  - a falha no meio, que desfaz tudo e devolve os gatilhos, o RLS e os índices;
  - a rede eliminada, que não volta.

  Em `test/platform/tenant-export.e2e.test.ts`, a exportação real grava a impressão, a entrega não muda nada e uma
  mudança na rede aparece.
- **Revisão independente** (01/12/2026), antes da junção. A primeira versão conferia só a auditoria e deixava passar:
  - gravações sem auditoria: a rotina da agenda, a fila de mensagens e o webhook do WhatsApp;
  - o XML da NFS-e baixado da Sefin.

  Por isso entrou a impressão digital. Também entraram:
  - os índices temporários;
  - o `NO KEY UPDATE`;
  - a recusa por código SQLSTATE;
  - a conferência de `purged_at` com as travas.
- **Ainda em aberto:** ensaiar o tempo numa cópia restaurada da maior rede, nunca no banco real, antes do primeiro uso.
  Enquanto a eliminação roda, o sistema inteiro espera. Para encerrar bem, a rede para de trabalhar antes de pedir a
  exportação final, e a plataforma suspende a rede logo depois da confirmação.
