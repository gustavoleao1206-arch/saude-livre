# ADR-0043 — O cadastro autoriza a comunicação

- **Situação:** aceita (06/12/2026).
- **Decisão do proprietário (06/12/2026):** "Os consentimentos de comunicação continua no cadastro. Não precisa de
  consentimento o paciente ao cadastrar já autoriza".
- **Substitui:** o opt-in do M02 (seção 2.4.5, "sem registro = não autorizado"), a exigência do termo publicado para
  autorizar (2.4.6) e a trava da lista de oportunidades do CRM pelo termo "Ofertas pelo histórico vacinal" (M11, decisão
  C4). O ADR-0017 continua valendo no resto (lista sob demanda, janela de 30 dias, "não quer mais receber").
- **Antecedente:** em 05/12/2026 o proprietário já tinha tirado a seção de consentimentos do formulário de cadastro
  ("exclua essa parte. nao precisa registrar autorizacao"). A seção continuava na ficha do paciente e em Configurações,
  e as listas do CRM ficavam vazias, porque ninguém mais registrava autorização.

## Decisão

1. **Sem registro, a pessoa está autorizada em todos os canais** (WhatsApp, SMS, e-mail e ligação) e em todas as
   finalidades (lembretes de vacinação, ofertas e promoções, ofertas pelo histórico vacinal). O "pode contatar?" continua
   exigindo pessoa ativa e o contato do canal no cadastro (`authorizedChannels`, `consentStatuses` em
   `patient-rules.ts`).
2. **O pedido para não receber é sempre respeitado.** O registro vazio da finalidade (o "não quer mais receber" do
   contato do CRM, `origin: crm_contact`, ou a revogação da unificação) tira a pessoa daquela finalidade, também depois
   dos 18 anos. Sem registro anterior, o pedido é gravado em nome do próprio titular, presencial e sem termo.
3. **O registro antigo com canais continua limitando**, enquanto quem o registrou ainda vale (o próprio adulto, ou o
   responsável legal efetivo do menor). Quando deixa de valer (a pessoa fez 18, ou o vínculo legal acabou), volta a
   valer o cadastro. `giver_no_longer_valid` não é mais devolvido; fica no enum por compatibilidade.
4. **CRM (M11 modo A):** a lista parte dos pacientes ativos, e não mais dos consentimentos. Quem foi cadastrado só como
   responsável (sem ser paciente) não entra nas listas; continua sendo o contato da criança. Nas doses compradas, só quem
   tem dose a contatar vendida na unidade (ela ou um cadastro duplicado dela). O menor é contatado pelo responsável
   legal efetivo que tem contato, a mãe primeiro (ADR-0040); sem ele, pelo contato do próprio cadastro. Quem registrou
   uma autorização que ainda vale continua sendo o contato.
5. **Unificação de duplicados:** o cadastro sem registro vale por todos os canais. O correto fica com os canais comuns
   aos dois, e um "não quero receber" do duplicado nunca se perde. Reativar um duplicado revoga todas as finalidades
   que ainda valiam nele, também as que valiam só pelo cadastro.
6. **Telas:** sai a seção "Consentimentos" da ficha do paciente e "Termos de consentimento" de Configurações; o aviso
   das oportunidades no CRM não fala mais em termo. A API dos termos e do registro continua (sem uso na tela), e os
   registros antigos ficam no banco: nada é apagado.

Sem migração: as restrições do banco já aceitam o registro vazio sem termo.

## Consequências

- As listas do CRM passam a mostrar os pacientes ativos com contato. No ccasaude.com, isso inclui os 2.364 pacientes
  importados, que não tinham autorização registrada.
- **LGPD (registro do responsável técnico):** o proprietário, como controlador, decidiu que o cadastro basta como base
  para a comunicação. A lista "Ofertas pelo histórico vacinal" usa o histórico de vacinas (dado de saúde) para oferta;
  o termo dela estava com o jurídico. O direito de se opor fica garantido pelo "não quer mais receber", que tira a
  pessoa da finalidade na hora e não volta sozinho.
- Hoje não há tela para desfazer um "não quero receber" (antes, a pessoa voltava por uma nova autorização na ficha).
  Se for preciso, entra como melhoria, com o OK do proprietário.
