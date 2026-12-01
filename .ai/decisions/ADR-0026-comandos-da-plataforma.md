# ADR-0026 — Comandos da plataforma e auditoria da plataforma (M15a e M15c)

- **Status:** proposto (29/11/2026, Fase B do M15, primeiro bloco; decisões M15-1 e M15-3 do proprietário). O número pode mudar na junção.
- **Contexto:**
  - o `admin:bootstrap` só cria a primeira rede e recusa quando já existe uma;
  - a análise do M15 (seção 5) pede comandos só no servidor, com o papel de migração, que tocam só a tabela de redes, a criação da rede e uma auditoria própria;
  - a rede de fora do grupo só entra com o contrato SaaS e os documentos da LGPD (M15-1), que ainda não existem.

## Decisão

1. **Comandos no servidor, sem rota HTTP.** `pnpm --filter @sl/api platform <comando> --operator "<quem>"`:
   - `tenants`: lista as redes com a situação e o uso em números (unidades ativas, usuários ativos, pessoas cadastradas), sem dado de negócio;
   - `tenant-create`: cria a rede ao lado das outras, pelo mesmo caminho do primeiro acesso (`runBootstrap` com `allowExistingTenants`), com os termos de consentimento em rascunho e a senha provisória entregue como no `admin:bootstrap`;
   - `tenant-suspend --slug --reason` e `tenant-reactivate --slug`.
2. **Trava da rede externa (M15-1).** `--external` exige `--saas-contract` e `--lgpd-docs` (referências, até 200 caracteres). O comando recusa sem gravar nada, e o banco também recusa (`tenants_external_docs_check`). Nenhum documento real foi registrado.
3. **Suspensão.** `tenants.status = 'inactive'` com `suspended_at` e `suspend_reason` (coerência garantida por `tenants_suspension_check`).
   - O comando encerra as sessões abertas da rede (`revoke_reason = 'tenant_suspended'`).
   - O login confere a situação da rede depois da senha: a senha certa recebe `auth.tenant_suspended`; a errada, a resposta de sempre.
   - A leitura da sessão confere a situação da rede a cada requisição e responde `auth.tenant_suspended`. A conferência fica na API (a transação da rede já lê `tenants`), sem mudar `auth_find_session`, ao contrário do que a análise previa.
   - As rotinas por rede já pulam a rede inativa (`job_tenant_ids`).
   - **Correção de 01/12/2026, achada na revisão do ADR-0034.** A lista de redes era lida uma vez por rodada, e uma rodada com chamadas externas dura minutos. A rede suspensa no meio dela ainda recebia nota, registro na RNDS e WhatsApp. Agora a rede é conferida de novo na própria transação (`tenantStillActive`, com `FOR SHARE` na linha da rede, para a suspensão esperar ou já ser vista):
     - **Filas fiscal, RNDS e de mensagens:** conferem na reserva e logo antes de cada chamada externa.
       - O emissor nacional confere na transação que reserva o número da DPS.
       - Se a rede foi suspensa, a reserva é desfeita sem contar a tentativa. Na mensagem, a tentativa reservada vence, e ela volta a ser candidata.
       - O que já foi feito lá fora continua sendo gravado.
     - **Job da agenda e despesas fixas:** conferem em cada transação.
     - **Conferências do razão:** conferem só antes de gravar o registro, para a trava não valer durante a leitura pesada.
     - **Importação de planilhas:** a prévia e a carga confirmada rodam em segundo plano com a sessão guardada. Elas conferem a rede antes de cada linha, com uma leitura simples e sem trava, e param como falha (`TenantSuspendedError`). O que entrou fica, e a prévia interrompida não vira "pronta".
     - **Webhook do WhatsApp:** continua gravando na rede suspensa: a situação da mensagem, a resposta (confirmar ou remarcar) e a oposição ("SAIR") são fatos de mensagens que já saíram. Uma resposta descartada se perderia, porque o WhatsApp não a reenvia.
     - **Limite conhecido:** a mensagem reservada e não enviada conta como tentativa para o máximo de 5 (`MESSAGE_MAX_ATTEMPTS`). Só pesa se ela já tiver falhado quatro vezes.
4. **Auditoria da plataforma.** Tabela global `platform_events` (operador, rede, ação, detalhes), sem RLS e sem acesso do `sl_app` nem do `sl_readonly`; só INSERT pelo dono (gatilho recusa UPDATE e DELETE). Toda execução dos comandos fica registrada, inclusive a listagem.
5. **Sem e-mail e sem serviço pago.** A senha provisória sai pelo terminal ou num arquivo novo com permissão 0600, como no primeiro acesso.

## Fica para os próximos blocos

- **Exportação da rede** (portabilidade): cifrada, com a chave por outro canal, fora do Git e de pastas sincronizadas, apagada depois da entrega. Pede um desenho próprio (o que exporta de cada tabela e em que formato).
- **E-mail por rede e escolha da rede no login (M15b)**, que muda a unicidade do e-mail e pede a suíte de isolamento com três redes.
- **Marca e limites por rede (M15d e M15e)** e as telas da plataforma.

## Consequências

- `platform_events` entra nas listas de limpeza (`apps/api/test/support/db.ts` e `scripts/lib/tenant-data.sh`), como tabela global.
- Contratos 0.30.0: o problema `auth.tenant_suspended`.
