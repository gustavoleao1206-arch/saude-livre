# Envio ao DATASUS: ligar, conferir e voltar atrás

Nada aqui foi feito em produção. Cada passo depende do OK do proprietário. São duas chaves separadas: a **tela** e o **envio**. A tela pode ser usada
semanas antes do envio.

## 1. Publicar (sessão principal)

1. Backup do banco, como nas outras publicações.
2. Juntar a branch `feature/claude-envio-datasus` na `develop` e publicar pelo caminho normal.
3. A subida aplica sozinha a migração `20261222230000_m08_envio_datasus`, que só acrescenta colunas e tabelas.
4. A correção como retificação oficial e o prazo no sino (ADR-0072) trazem outras duas migrações, `20261227090000_m08_correcao_como_retificacao` e
   `20261227100000_m14c_avisos_prazo_datasus`. Só acrescentam: nenhuma linha muda e nada é retransmitido.
5. Sem variável nova: a tela anterior continua valendo e nenhuma dose sai. A única diferença visível é o nome no menu, que passa a "Envio ao DATASUS".

**Conferir:** `/aplicacoes/envios` abre como antes, com os mesmos totais; o registro de uma aplicação funciona; o estoque e o pacote baixam uma vez só.

## 2. Ligar a tela nova, por unidade

No Coolify, só o proprietário: `OFFICIAL_RECORDS_REDESIGN_UNITS` com o id da unidade. Várias, separadas por vírgula. Reiniciar o web.

**Conferir no login dele, sem gravar:**

- O menu diz "Envio ao DATASUS". O topo mostra ambiente "Não liberado".
- A soma dos quatro indicadores é o total de aplicações desde 28/11/2026 (as anteriores não têm registro de envio e ficam fora).
- Uma dose com cadastro incompleto mostra o que falta, e o botão abre o campo certo.

**Voltar atrás:** apagar a variável e reiniciar o web. A tela anterior volta, sem perda.

## 3. Homologação

Numa instalação separada, com banco próprio e só dados fictícios. A API recusa subir em homologação num banco sem "homolog" no nome, para dado real não ir
parar lá. Seguir `ROTEIRO-INTEGRADOR.md`.

Variáveis da API nessa instalação: `RNDS_PROVIDER=fhir` e `RNDS_ENVIRONMENT=homologation`.

## 4. Ligar o envio em produção, uma unidade por vez

Só depois de a RNDS aprovar a credencial de produção daquela unidade e de o sistema anterior parar de enviar.

1. No Coolify, o proprietário define na API `RNDS_PROVIDER=fhir`, `RNDS_ENVIRONMENT=production` e `RNDS_PRODUCTION_ENABLED=true`, e reinicia. **Nada sai ainda:**
   cada unidade continua pausada.
2. Em Envio ao DATASUS › Configuração, na unidade: informar o identificador do solicitante, o CNES autorizado e a validade. Salvar.
3. Clicar em "Testar conexão". O teste entra na RNDS e sai; nenhuma dose é criada.
4. Resolver o que a lista de conferência apontar.
5. Escolher "Enviar as doses aplicadas a partir de" (hoje ou depois; o passado não é aceito), confirmar que nenhum outro sistema envia as doses dessa
   unidade e ligar.

**Conferir na primeira dose:** ela passa a "Confirmado pela RNDS" em alguns minutos, o painel mostra o identificador da RNDS, e a carteira do paciente no Meu SUS
Digital mostra a dose uma vez só. Acompanhar a tela por três dias úteis antes de ligar a outra unidade.

As doses anteriores ao início ficam em "Em conferência", como "Anterior ao início do envio". Nenhuma sai sozinha.

A dose confirmada que for **corrigida** na Central vai sozinha, como retificação oficial do mesmo registro. O original fica como "Corrigida por outro registro".

A dose confirmada que for **estornada** e aplicada de novo fica como "Espera o registro anterior". Abrir o registro anterior e decidir: excluído da RNDS, o novo
sai sozinho.

A partir daqui, o sino avisa os registros perto do prazo e fora do prazo da unidade. Antes de ligar, ele não avisa.

## 5. Parar o envio

| Quero parar | Como | Efeito |
|---|---|---|
| Uma unidade | Configuração › "Alterar ou pausar" › desmarcar "Enviar as doses desta unidade" › "Salvar e pausar" | As doses dela esperam na fila, com o prazo à vista. **As aplicadas durante a pausa também saem quando o envio voltar** |
| Tudo | `RNDS_PROVIDER=disabled` na API e reiniciar | Nenhuma unidade envia |
| Voltar a versão anterior do sistema | Publicar a revisão anterior, com `RNDS_PROVIDER=disabled` | Ver abaixo |

**Religar uma unidade pausada.** Ela volta com o início que já tinha. Se outro sistema enviou doses durante a pausa, marcar cada uma como "Já foi registrada"
**antes** de religar, ou escolher um início novo: as anteriores a ele ficam separadas para conferência.

**Voltar a versão.** A versão anterior funciona com o banco já migrado, porque nada foi removido (ensaiado em 22/12: os testes de aplicação dela passam nesse
banco, menos um, explicado a seguir). Duas condições:

- **`RNDS_PROVIDER=disabled` é obrigatório.** A versão anterior pediria a exclusão na RNDS a cada estorno, sozinha. O banco agora recusa, e a fila dela
  pararia nesse ponto. Desligada, ela não tenta. O estorno em si funciona.
- Ela não conhece a retificação, nem a que nasce de uma correção na Central: antes de voltar, conferir que não há nenhuma na fila.

Não desfazer a migração: ela guarda os identificadores e as provas do envio. O que a RNDS já confirmou continua valendo lá.

## 6. Rotina

- Diária: olhar o sino, abrir a tela e resolver "Exigem ação". Vazia, não há nada a fazer.
- Depois de uma queda longa da RNDS: "Tentar todas de novo" devolve à fila, de uma vez, as doses que pararam.
- A cada 15 dias: a conferência das tabelas (`TABELAS.md`).
- Antes de vencer o certificado: trocar em Fiscal › Configuração **e** atualizar no portal do DATASUS. A credencial só aceita o certificado cadastrado lá.
