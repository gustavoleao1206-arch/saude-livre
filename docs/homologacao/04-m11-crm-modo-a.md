# Roteiro 04 — M11 CRM, modo A

> **Situação:** modo A implementado (ADR-0017; telas da T-0026, de 27/11/2026; anulação do registro de contato da T-0034, de 29/11/2026), esperando a homologação do proprietário. O uso real das ofertas espera o termo aprovado pelo jurídico.
> **Onde testar:** só no sistema local, com a rede de demonstração ([preparação](README.md#2-preparar-o-ambiente)). Nunca no ccasaude.com.

## Objetivo

Conferir que a recepção tem, por unidade, a lista de quem contatar, calculada na hora pelo cartão de vacinas, e que:

- **Doses compradas** mostra quem comprou uma dose e ainda não tomou, com a autorização de lembretes;
- **Oportunidades** mostra quem pode tomar uma dose agora e autorizou as ofertas pelo histórico vacinal, com o preço da unidade;
- cada pessoa aparece só com os canais autorizados e, no menor, com o responsável que autorizou, sem CPF e sem as doses já tomadas;
- o contato é registrado com resultados fixos, sem texto livre, e "Não quer mais receber" retira a autorização na hora;
- o histórico guarda tudo, e a anulação de um registro segue a regra: o autor em 24 horas; depois disso, ou no registro de outra pessoa, o Gerente;
- o sistema não manda mensagem nem liga: quem contata é a pessoa da recepção.

## Quem testa

- **Recepção Teste Maceió** (`recepcao.mcz@exemplo.test`): vende, registra as autorizações e trabalha a lista.
- **Gerente Teste Maceió** (`gerente.mcz@exemplo.test`): registra um contato e anula o de outra pessoa.
- **Caixa Teste Maceió** (`caixa.mcz@exemplo.test`) e **Aplicadora Teste Maceió** (`aplicador.mcz@exemplo.test`): só para conferir que não veem o CRM.
- **Administrador** (`admin@rede-demo.test`): confere o termo e a auditoria.

Todos trabalham na unidade **Demo Maceió - Ponta Verde**. Para ter a Recepção e o Gerente abertos ao mesmo tempo, use dois navegadores (as janelas anônimas dividem o mesmo login).

## Antes de começar

- O sistema local ligado (`pnpm dev`), as pessoas de teste criadas e a [base comum](README.md#24-base-comum) feita, com o preço de rede de R$ 150,00 da **Influenza quadrivalente**.
- **Faça este roteiro antes do 05 (Pacotes).** O 05 vende um pacote ao Pedro e aplica a dose dele na Recife: depois disso, ele sai das oportunidades da gripe na Maceió, e os passos 9, 10 e 15 deste roteiro mudam.
- Pessoas fictícias da rede de demonstração usadas aqui:

  | Pessoa | Quem é | Autorizações que já vêm na demonstração |
  |---|---|---|
  | Helena Dantas Rocha | 37 anos, com WhatsApp | **Lembretes de vacinação** por WhatsApp |
  | Beatriz Dantas Rocha | 7 anos; a responsável legal é a mãe, a Helena | nenhuma |
  | Pedro Cavalcanti Moura | 4 anos; a responsável legal é a mãe, a Juliana Cavalcanti Moura | **Lembretes de vacinação** por WhatsApp, dada pela Juliana |

  Ninguém tem ainda **Ofertas pelo histórico vacinal**: a Parte A registra.
- As listas são calculadas na hora, pelo cartão de vacinas e pelo calendário SBIm (regras a validar pelo responsável técnico). Por isso, o que os roteiros anteriores deixaram muda o que aparece:
  - se o roteiro 02 foi feito, a Helena já tem uma Influenza "A aplicar" (a dose estornada) e uma dose de febre amarela de outro local;
  - o roteiro 03 marca para o Pedro uma Influenza "a vender", sem venda: a linha da gripe dele continua nas oportunidades;
  - se algum roteiro vendeu ou aplicou a gripe no Pedro, a linha dele muda, mas a regra é a mesma.

## Passo a passo

### Parte A — Preparar os dados

1. Como **Administrador**, abra **Administração → Configurações** e vá até **Termos de consentimento**.
   - **Esperado:** em **Ofertas pelo histórico vacinal** está a "Versão 1 · Publicado". Em **Ver texto da versão 1**, o texto começa com "[Demonstração — sem validade jurídica.]". Na rede de demonstração, o termo já nasce publicado, só para o teste. Numa rede real, ele nasce como rascunho e só é publicado depois da aprovação do jurídico.
2. Entre como **Recepção Teste Maceió**. Em **Comercial → Vendas e caixa**, clique em **Nova venda**. Em **Buscar pagador por nome**, digite `Dantas` e, em **Pagador**, escolha **Helena Dantas Rocha**. No **Item 1**: **Tipo do item** Vacina, **Vacina ou serviço** Influenza quadrivalente, quantidade 1, **Beneficiário** Helena Dantas Rocha e **Quando aplicar** **Agendar**. Clique em **Adicionar item** e preencha o **Item 2** igual, com o **Beneficiário** **Beatriz Dantas Rocha**. Clique em **Salvar rascunho**, depois em **Confirmar venda**, marque a caixa de confirmação e clique em **Confirmar operação**.
   - **Esperado:** a venda fica **Confirmada**, com R$ 300,00. As duas doses ficam compradas e ainda sem horário marcado. Anote o número da venda.
3. Em **Atendimento → Pacientes**, busque `Dantas Rocha` e abra **Beatriz Dantas Rocha**. Na seção **Consentimentos de comunicação**, abaixo do quadro, há três botões **Ações**, um por finalidade, na mesma ordem do quadro. Clique no primeiro, o de **Lembretes de vacinação**, e em **Alterar**. Na janela, marque **WhatsApp**, escolha a **Forma \*** "Termo assinado" e clique em **Salvar registro**.
   - **Esperado:** a seção avisa "Quem autoriza é o responsável legal". A janela **Autorizar** mostra "Lembretes de vacinação" no alto, a **Versão do termo \*** com a versão 1 e **Quem autorizou \*** já com **Helena Dantas Rocha**. Depois de salvar: "Consentimento registrado." e, no quadro, WhatsApp "Autorizado", com "Pode contatar? Sim".
4. Abra **Helena Dantas Rocha**. Clique no terceiro botão **Ações**, o de **Ofertas pelo histórico vacinal**, e em **Alterar**. Marque **WhatsApp**, escolha a **Forma \*** "Termo assinado" e clique em **Salvar registro**.
   - **Esperado:** **Quem autorizou \*** vem com "O próprio titular". Depois de salvar: "Consentimento registrado." Em **Ofertas pelo histórico vacinal**, WhatsApp fica "Autorizado", com "Pode contatar? Sim"; os outros canais ficam "Não autorizado".
5. Busque `Cavalcanti Moura`, abra **Pedro Cavalcanti Moura** e registre do mesmo jeito a autorização de **Ofertas pelo histórico vacinal**, só com **WhatsApp** e a forma "Termo assinado".
   - **Esperado:** **Quem autorizou \*** vem com **Juliana Cavalcanti Moura**: no menor, quem autoriza é o responsável legal. Depois de salvar, WhatsApp fica "Autorizado", com "Pode contatar? Sim".

### Parte B — As duas listas (Recepção)

6. Abra **Comercial → CRM**.
   - **Esperado:** a página **Lista de contatos**, com "Unidade Demo Maceió - Ponta Verde · O sistema não envia mensagens nem faz ligações.", os links **Lista de contatos** e **Histórico**, as abas **Doses compradas** e **Oportunidades**, o filtro **Linha do cartão** ("Todas as linhas") e "Calculada em", com a data de hoje.
7. Na aba **Doses compradas**, confira o cartão da **Helena**.
   - **Esperado:** "37 anos". Em **Quem atende**: "A própria pessoa · Helena Dantas Rocha", o telefone (79) 99876-1010 com o selo WhatsApp e "Canais autorizados: WhatsApp". O e-mail dela não aparece: o canal e-mail não está autorizado. Em **Doses a tomar**: "Influenza (gripe) · Dose anual", "pode tomar desde" e uma data, e "Venda" com o número anotado, "· Influenza quadrivalente" (se o roteiro 02 foi feito, aparece também a venda daquele roteiro). Os botões **Registrar contato** e **Histórico**. Não aparece CPF, nem dose já tomada.
8. Confira o cartão da **Beatriz**.
   - **Esperado:** "7 anos · menor". Em **Quem atende**: "Responsável legal · Helena Dantas Rocha", o telefone com WhatsApp e "Canais autorizados: WhatsApp". Em **Doses a tomar**: "Influenza (gripe) · 1ª dose", com a venda. O **Pedro** não está nesta aba: ele não tem dose comprada.
9. Abra a aba **Oportunidades**.
   - **Esperado:** o aviso "Ofertas só para quem autorizou, pelo canal autorizado. Não insista com quem pediu para não receber." O **Pedro** aparece com as doses que pode tomar agora pelo calendário, entre elas "Influenza (gripe) · 1ª dose", com "Influenza quadrivalente · R$ 150,00", o preço vigente na unidade; as linhas sem vacina com preço na unidade aparecem sem preço. Em **Quem atende**: "Responsável legal · Juliana Cavalcanti Moura". A **Helena** aparece também, mas **sem** a linha da gripe: quem já comprou a dose sai das oportunidades e fica nas doses compradas. A **Beatriz** não aparece: não autorizou as ofertas. (Numa rede sem o termo publicado, o aviso diria que a lista depende do termo e fica vazia.)
10. Em **Linha do cartão**, escolha **Influenza (gripe)** e olhe as duas abas. Depois, volte para **Todas as linhas**.
    - **Esperado:** em **Oportunidades**, só o Pedro, só com a linha da gripe. Em **Doses compradas**, a Helena e a Beatriz.

### Parte C — Registrar o contato (Recepção)

11. Em **Doses compradas**, clique em **Registrar contato** no cartão da **Beatriz**.
    - **Esperado:** abre **Registrar contato · Beatriz Dantas Rocha**, com "A conversa não fica no sistema." Os campos: **Canal** (só com WhatsApp), **Resultado**, com seis opções fixas ("Vai à unidade", "Comprou ou agendou", "Não atendeu", "Sem interesse agora", "Contato errado" e "Não quer mais receber"), e **Vacinas de que se falou (ao menos uma)**, com Influenza (gripe) já marcada. Não há campo de texto livre.
12. Em **Resultado**, escolha "Não quer mais receber", sem salvar.
    - **Esperado:** aparece o quadro "Isso retira, agora, a autorização desta lista em todos os canais.", com "Finalidade: **Lembretes de vacinação**" (é a autorização desta lista) e a caixa "Confirmo a retirada da autorização". O botão **Salvar contato** fica desabilitado enquanto a caixa estiver desmarcada.
13. Troque o **Resultado** para "Não atendeu", desmarque a vacina e clique em **Salvar contato**. Depois, marque a vacina de novo e salve.
    - **Esperado:** sem vacina, "Confira os campos indicados antes de registrar o contato." e "Escolha ao menos uma vacina". Com a vacina, a janela fecha com "Contato registrado. A pessoa continua na lista, com o último contato atualizado." O cartão da Beatriz ganha "Último contato:", com a data de hoje, "Não atendeu · WhatsApp".
14. No cartão da **Helena**, registre um contato com o **Resultado** "Vai à unidade".
    - **Esperado:** "Contato registrado. Sai das listas por 30 dias." A Helena some de **Doses compradas** e também de **Oportunidades**.
15. Na aba **Oportunidades**, registre o contato do **Pedro** com o **Resultado** "Não quer mais receber". Marque "Confirmo a retirada da autorização" e clique em **Salvar contato**.
    - **Esperado:** o quadro mostra "Finalidade: **Ofertas pelo histórico vacinal**". Depois de salvar: "Autorização retirada: Ofertas pelo histórico vacinal. A pessoa só volta com uma nova autorização, registrada no cadastro." O Pedro sai de **Oportunidades**.
16. Abra a ficha do **Pedro** em **Atendimento → Pacientes** e veja a seção **Consentimentos de comunicação**.
    - **Esperado:** **Ofertas pelo histórico vacinal** voltou a "Não autorizado" em todos os canais. **Lembretes de vacinação** continua "Autorizado" por WhatsApp: só a finalidade da lista foi retirada. No **Histórico de consentimentos**, o registro mais novo diz "Canais: Nenhum — revogação total", "Quem solicitou: Responsável legal: Juliana Cavalcanti Moura" e "Pedido no contato do CRM".
17. Abra a ficha da **Beatriz**. Clique no primeiro botão **Ações** (o de **Lembretes de vacinação**) e em **Excluir**. Na janela **Retirar canais**, clique em **Retirar todos**, confira **Quem solicitou \*** (Helena Dantas Rocha), escolha a **Forma \*** "Verbal, presencial" e clique em **Salvar registro**. Volte a **Comercial → CRM**.
    - **Esperado:** "Consentimento registrado." Na **Lista de contatos**, a Beatriz sumiu de **Doses compradas** na hora: a lista acompanha a retirada da autorização, sem esperar.
18. Devolva a autorização: na ficha da **Beatriz**, primeiro botão **Ações** → **Alterar**. Marque **WhatsApp**, escolha a **Forma \*** "Termo assinado" e clique em **Salvar registro**.
    - **Esperado:** "Consentimento registrado." A Beatriz volta a **Doses compradas**, com o último contato "Não atendeu".

### Parte D — Histórico e anulação

19. Clique em **Histórico**, o link no alto da página do CRM.
    - **Esperado:** **Histórico de contatos**, com "Do mais novo para o mais antigo. Todos os contatos da unidade." Os três contatos aparecem com a data e a hora, o nome da pessoa, "Quem foi contatado: …", e **Lista**, **Canal**, **Resultado** e **Vacinas de que se falou**. O do Pedro tem o selo "Autorização retirada" e "Quem foi contatado: Juliana Cavalcanti Moura · Responsável legal".
20. Volte à **Lista de contatos** e clique em **Histórico** no cartão da **Beatriz**.
    - **Esperado:** só os contatos da Beatriz, com "Filtrado pela pessoa selecionada." e o link **Ver todos os contatos**.
21. No histórico completo, no contato da **Helena** ("Vai à unidade"), clique em **Ações** e em **Excluir**. Escolha o motivo "Resultado errado" e clique em **Confirmar exclusão**.
    - **Esperado:** a janela "Excluir este registro de contato?" explica "O registro fica no histórico, marcado como anulado, e a pessoa volta à lista se ainda tiver doses a oferecer." **Confirmar exclusão** só funciona depois de escolher um dos quatro motivos fixos ("Registrado na pessoa errada", "Resultado errado", "Canal errado" e "Registro em dobro"). Depois, o contato fica com o selo "Anulado", "Resultado errado" e "Anulado por Recepção Teste Maceió em …". Na **Lista de contatos**, a Helena volta às duas abas. Quem registrou anula o próprio registro nas primeiras 24 horas.
22. Em outro navegador, entre como **Gerente Teste Maceió**, abra **Comercial → CRM** e, em **Doses compradas**, registre um contato da **Beatriz** com o **Resultado** "Contato errado".
    - **Esperado:** o Gerente vê as mesmas listas da unidade, com o botão **Registrar contato**. Ao salvar, "Contato registrado. A pessoa continua na lista, com o último contato atualizado."
23. No navegador da **Recepção**, abra **Histórico**, recarregue a página e clique em **Ações** no contato que o Gerente acabou de registrar.
    - **Esperado:** **Excluir** aparece desabilitado, com "Passadas 24 horas, ou num registro de outra pessoa, só o Gerente anula."
24. Como **Gerente**, em **Histórico**, exclua o contato do **Pedro** ("Não quer mais receber") com o motivo "Resultado errado".
    - **Esperado:** a janela acrescenta "A autorização retirada não volta: só o titular autoriza de novo." Depois, o registro fica "Anulado", e o Pedro **não** volta a **Oportunidades**: a autorização continua retirada.
25. Como **Recepção**, registre de novo, na ficha do **Pedro**, a autorização de **Ofertas pelo histórico vacinal** (WhatsApp, "Termo assinado") e volte à **Lista de contatos**.
    - **Esperado:** o Pedro volta a **Oportunidades**. Só uma nova autorização devolve a pessoa à lista.

### Parte E — Quem vê o quê

26. Entre como **Caixa Teste Maceió** e, depois, como **Aplicadora Teste Maceió**. Em cada uma, confira o menu e abra o endereço <http://localhost:3100/crm>.
    - **Esperado:** o item **CRM** não aparece no menu de nenhuma das duas. Pelo endereço, a página mostra "Você não tem acesso ao CRM nesta unidade." A lista fica com a Recepção, o Gerente e o Administrador.

### Parte F — Auditoria (Administrador)

27. Como **Administrador**, abra **Administração → Auditoria** e filtre por **Ação**, uma de cada vez: "Lista de contatos do CRM aberta", "Contato do CRM registrado", "Registro de contato do CRM anulado" e "Consentimento registrado".
    - **Esperado:** os eventos aparecem com a data e a unidade. A abertura da lista guarda qual lista foi aberta e quantas pessoas apareceram, sem nomes. O registro do contato guarda a lista, o canal, o resultado e se a autorização foi retirada, sem as vacinas e sem texto de conversa. Nenhum evento mostra o nome da pessoa na lista geral.

## O que fica de fora

- **Os modos B e C:** as mensagens automáticas pelo WhatsApp oficial e o chatbot com IA. Dependem das decisões C1 (canal e número), C5 (quem atende as respostas), C6 (limites de mensagens) e C8 (contratar a API do WhatsApp, serviço pago).
- **O uso real das ofertas:** antes de oferecer vacina pela lista de **Oportunidades** a pessoas reais, o jurídico aprova o termo "Ofertas pelo histórico vacinal" (minuta em `.ai/legal/termo-historico-vacinal-minuta.md`), e o administrador o publica em **Configurações**. Na demonstração o termo já vem publicado só para o teste; numa rede real, sem o termo publicado, ninguém autoriza e a lista fica vazia, com o aviso.
- **O preço na oferta:** o jurídico confere o uso do preço, pelas regras de propaganda de imunobiológicos (decisão C7).
- **As regras do calendário:** o responsável técnico valida as regras da situação vacinal, que decidem quem entra nas listas.
- **O contato em si:** o sistema não liga nem manda mensagem. A conversa acontece fora dele, e só o resultado é registrado.

## Registro

Ao terminar, mande ao Claude o resultado no formato do [README desta pasta](README.md#4-como-registrar-o-homologado).

**Referências técnicas:** `.ai/architecture/M11-chatbot.md` (seção 3.1) · `.ai/decisions/ADR-0017-crm-lista-de-contatos-sob-demanda.md` · `.ai/reports/T-0026-review.md` · `.ai/reports/T-0034-review.md` · `.ai/legal/termo-historico-vacinal-minuta.md`.
