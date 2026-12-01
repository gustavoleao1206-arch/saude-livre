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
   - **nada mudou depois da geração do arquivo.** A conferência usa a auditoria da rede (`audit_events`):
     - conta toda ação registrada a partir de 5 minutos antes da geração, menos as que não mudam dado: entrar, consultar,
       baixar, os links da agenda e a própria entrega (`NON_CHANGING_ACTIONS` e os prefixos `auth.`, `tenant_export.` e
       `calendar_feed.`);
     - os 5 minutos cobrem a transação que começou antes do retrato do banco e terminou depois dele: ela fica fora do
       arquivo, e a auditoria leva a hora do começo;
     - uma ação desconhecida, inclusive uma nova, conta como mudança. A conferência falha fechada;
     - com mudança, a rede precisa de uma exportação nova, e o prazo conta de novo.

   Na recusa, o comando não trava as tabelas nem apaga nada.
3. **Como elimina.** Numa única transação, com o contexto da rede:
   1. trava a linha da rede e todas as tabelas da rede em `ACCESS EXCLUSIVE`, com `lock_timeout` de 15 s:
      - a lista vem do catálogo do banco: toda tabela com `tenant_id`, menos `platform_events`. Uma tabela nova entra
        sozinha;
      - se o sistema está em uso e as travas não vêm, o comando recusa;
   2. confere as condições de novo;
   3. só nesta transação, desliga o RLS forçado (`NO FORCE ROW LEVEL SECURITY`) e os gatilhos de usuário ligados.
      Entre eles, estão os de "só inclusão" da auditoria e dos livros-razão. O papel de migração é o dono das tabelas.
      As chaves estrangeiras continuam valendo;
   4. apaga as linhas da rede **num só comando**, um `DELETE` por tabela em CTEs:
      - as referências cruzadas com `RESTRICT` são conferidas no fim do comando, quando os dois lados já saíram. Existem
        ciclos, como recebimento e pedido de estoque, ou título e pagamento;
      - uma referência de fora da rede barra o comando inteiro;
   5. confere que não sobrou linha da rede;
   6. religa exatamente os mesmos gatilhos e o RLS forçado e confere o estado;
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

- Migração `20261201140000_m15_eliminacao_da_rede`. Ela traz:
  - `tenants.purged_at` e a restrição `tenants_purged_check`;
  - as ações `tenant.purge_checked` e `tenant.purged` na auditoria da plataforma.
- Sem contrato novo, sem rota e sem tela. O web não muda.
- Testes em `test/platform/tenant-purge.e2e.test.ts`, com duas redes que têm linha em toda tabela de tenant (a base da
  matriz de RLS, agora em `test/support/full-tenant.ts`):
  - as recusas, sem apagar nada;
  - a eliminação completa, sem tocar na outra rede;
  - a falha no meio, que desfaz tudo e devolve os gatilhos e o RLS;
  - a rede eliminada, que não volta.
- **Limite conhecido:** a conferência de mudança depende da auditoria. Uma gravação sem auditoria depois do arquivo não
  é vista. Os módulos auditam as ações de negócio, e as rotinas automáticas só rodam com a rede ativa. Para encerrar
  bem, a rede para de trabalhar antes de pedir a exportação final. A plataforma suspende a rede logo depois da
  confirmação.
