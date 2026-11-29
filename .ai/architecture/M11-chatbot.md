# Etapa 9 — M11 CRM comercial: chatbot e ofertas pelo cartão de vacinas (Fase A, análise)

> **Situação:** análise feita em 22/11/2026, a pedido do proprietário: "O cartão será usado como registro das vacinas que o cliente já tomou e o que poderemos oferecer no chatbot". Ele aprovou a análise ("pode seguir").
>
> **Decisões C2, C3, C4 e C7 respondidas em 22/11 (seção 4).** Elas envolvem serviço pago, uso de dado de saúde para oferta e regras de publicidade em saúde.
>
> **Modo A em arquitetura desde 22/11/2026** ("Comece a trabalhar o módulo Pacotes e CRM"; seção 3.1, decisões C9 a C12). O código pode ser feito agora; o **uso** da lista de oportunidades espera o termo aprovado pelo jurídico, porque sem termo publicado ninguém dá o consentimento novo.

## 1. Objetivo

Usar o cartão de vacinas para lembrar e oferecer à pessoa as vacinas que ela pode tomar, por um canal de mensagens (WhatsApp), com consentimento, sem mandar o que ela já tomou e com um caminho simples até a unidade.

## 2. Fase A — Análise

### 2.1 O que já existe

| Peça | Onde | Situação |
|---|---|---|
| Cartão de vacinas: aplicações da rede e doses de outro local | M08, T-0022 e ADR-0014 | Feito |
| Situação vacinal: "pode tomar agora" e "próximas doses", pelo calendário SBIm | `vaccinationStatus`, contratos 0.10.0 | Feito; o RT valida as regras |
| Consentimentos por finalidade e canal: `vaccination_reminders` e `promotions`; WhatsApp, SMS, e-mail e ligação | M02 (T-0006) | Feito; o termo precisa citar o uso do histórico (C4) |
| Revogação do consentimento | M02 | Feito |
| Agendamento | M07 | **Não feito**: sem ele, o chatbot só leva a pessoa até a unidade |

### 2.2 Três jeitos de usar, do mais simples ao mais caro

| # | Modo | O que faz | Custo e risco |
|---|---|---|---|
| A | **Lista de oportunidades** (sem chatbot) | Uma tela do CRM lista, por unidade, quem tem dose "pode tomar agora" **e** consentimento de contato. A recepção liga ou manda mensagem pelo WhatsApp da unidade, à mão | Sem serviço pago. O dado não sai do sistema. Dá para começar já |
| B | **Lembretes e ofertas automáticos** | O sistema manda mensagens de modelo pelo WhatsApp oficial ("a 2ª dose da Hepatite A de Ana já pode ser tomada"), com o link ou o telefone da unidade | API oficial paga por mensagem. Os modelos passam pela aprovação da Meta. Pede consentimento específico e limite de frequência |
| C | **Conversa (chatbot)** | A pessoa escreve, e o bot responde sobre doses, preços, endereço e horário, e passa para um atendente | Depende do modo B. Com IA generativa, o dado de saúde passa pelo fornecedor de IA (contrato de operador e transferência internacional). Sem IA, só menus |

**Recomendação do Claude:**
- começar pelo **A** (custo zero, valida a lista e o consentimento);
- depois o **B**, só com lembretes de dose e mensagens de modelo;
- o **C** fica para depois do M07 (agenda), começando por menus e atendimento humano, sem IA generativa.

### 2.3 LGPD e publicidade (a confirmar com o jurídico)

- **Dado sensível:** o histórico de vacinas é dado de saúde (LGPD art. 5º, II).
- **Lembrete × oferta:** usar esse dado para **ofertas** pede consentimento específico e destacado para essa finalidade (art. 11). O lembrete de dose pode ter outra base legal, mas a recomendação é pedir consentimento para os dois.
- **Termo novo e versionado** (C4). O termo atual de "Ofertas e promoções" não diz que o histórico de vacinas será usado, então precisa de um termo novo que diga:
  - quais dados entram (vacinas tomadas e situação vacinal);
  - para quê (lembretes e ofertas de doses);
  - por qual canal;
  - como parar (responder "SAIR" e revogar na unidade).
- **Menores:** a mensagem vai para o responsável legal, com o consentimento dele.
- **Mínimo necessário:**
  - a mensagem não traz CPF nem diagnóstico, só a pessoa, a vacina e a dose;
  - nada de dado de saúde em URL de link;
  - o link leva a uma página que pede identificação.
- **Publicidade em saúde:**
  - as regras da Anvisa sobre propaganda de medicamentos e imunobiológicos (RDC 96/2008) e o Código de Defesa do Consumidor limitam o que se pode dizer, sobretudo o preço e a promoção de vacinas;
  - o jurídico valida os modelos de mensagem antes do uso.
- **Registro:** cada mensagem enviada e cada consentimento usado entram na auditoria, sem o texto livre da conversa.

### 2.4 Canal: WhatsApp oficial

- **Única via aceita:** a **WhatsApp Business Platform**, pela API da Meta direto ou por um parceiro (BSP). Automação sobre o WhatsApp comum viola os termos e pode bloquear o número.
- **Mensagens iniciadas pela empresa:** usam **modelos aprovados**, nas categorias "utilidade" (lembrete) e "marketing" (oferta), com preços diferentes por mensagem. A tabela vigente da Meta fica a confirmar.
- **Opt-in:** a política do WhatsApp exige o aceite da pessoa para receber. O consentimento do M02 cobre isso, se o termo disser.
- **Número:** um da rede ou um por unidade (C1).
- **Segredos:** o token da API e o segredo do webhook ficam só no ambiente de produção, nunca no repositório.

### 2.5 Fora do escopo

- Prescrição e orientação clínica pelo bot: o bot não diz se a pessoa "deve" tomar; ele mostra a sugestão do calendário e leva ao profissional.
- Compra e pagamento pelo WhatsApp.
- Campanhas por SMS e e-mail (podem reaproveitar a mesma fila depois).

## 3. Fase B — Arquitetura

### 3.1 Modo A — Lista de contatos da recepção (iniciada em 22/11/2026, "Comece a trabalhar o módulo Pacotes e CRM"; API feita, ADR-0017)

O modo A não tem serviço pago e não envia nada. É uma tela do CRM, por unidade, com duas listas:

| Lista | Quem entra | Consentimento exigido | Natureza |
|---|---|---|---|
| **Doses compradas** | Quem tem direito de dose pendente vendido na unidade **e** já pode tomar a dose pelo calendário. Com o M09, entram também as doses de pacote atrasadas | `vaccination_reminders` (existe, M02) | Lembrete de serviço já comprado |
| **Oportunidades** | Quem tem dose "pode tomar agora" pelo calendário SBIm, sem direito pendente daquela linha | `vaccine_history_offers` (**nova**, C4) | Oferta, com o preço da unidade (C7) |

**Finalidade nova de consentimento.**
- `vaccine_history_offers`, com o rótulo curto "Ofertas pelo histórico vacinal" (cabe nos botões a 375 px); o termo traz o nome completo, "lembretes e ofertas pelo histórico de vacinas".
- Entra no enum dos contratos e nos CHECK de `consent_terms` e `consent_events`.
- **O código não depende do jurídico.** Sem um termo publicado para essa finalidade, ninguém consegue dar o consentimento e a lista de oportunidades fica vazia. O termo da minuta só entra em Configurações depois da aprovação.

**De qual unidade é a pessoa (C9).** A pessoa aparece na lista de uma unidade só:
1. a da última aplicação na rede;
2. sem aplicação, a da última venda em que ela é beneficiária;
3. sem nenhuma das duas, a do cadastro (`registered_unit_id`).

Na lista de doses compradas, vale a unidade da venda, que é onde a dose pode ser aplicada até a Etapa 7.

**Cálculo sob demanda (decisão técnica do Claude, ADR-0017):**
- a API lê as pessoas da unidade com o consentimento vigente;
- lê as doses delas (aplicações não estornadas e doses de outro local não anuladas);
- roda `vaccinationStatus()` dos contratos, a mesma função do cartão;
- ordena e pagina em memória;
- nada é gravado até alguém registrar o contato.

Assim a lista está sempre em dia com a aplicação e com a revogação. O teste de desempenho mede uma unidade com 5 mil pessoas com consentimento: p95 de 355 ms na primeira página (22/11/2026). Se passar do limite de 2 s, a lista passa a ser um retrato diário, calculado de madrugada pelo padrão dos jobs.

**Cada linha mostra:**
- a pessoa, com a idade;
- quem atende: o próprio ou, no menor, o responsável legal que deu o consentimento;
- só os canais autorizados, com os telefones;
- as doses (linha do cartão, dose e "desde dd/mm/aaaa");
- o preço vigente na unidade de cada vacina daquela linha;
- o último contato.

Não mostra CPF nem outra informação de saúde.

**Registro do contato (`crm_contacts`, só INSERT):**
- unidade, pessoa, quem foi contatado, lista, canal, linhas oferecidas e resultado;
- **resultados:** vai vir, comprou ou agendou, não atendeu, sem interesse, número errado e **não quer mais receber**;
- sem texto livre: a conversa não fica no sistema;
- **"não quer mais receber"** revoga, na mesma transação, a finalidade inteira (todos os canais) pelo fluxo do M02;
- depois de um contato, a pessoa sai das duas listas por **30 dias** (C10).

**Rotas:**

| Rota | Permissão | Notas |
|---|---|---|
| `GET /crm/contact-list?unitId&list&group?&cursor` | `crm.read` na unidade | Leitura auditada (`crm.contact_list_viewed`, com a lista e a quantidade, sem nomes) |
| `POST /crm/contacts` | `crm.contact` na unidade | `Idempotency-Key`. Confere de novo que a pessoa está na lista e que o canal está autorizado. Auditado (`crm.contact_registered`) |
| `GET /crm/contacts?unitId&personId?&cursor` | `crm.read` | Histórico de contatos |

**Permissões (C11):**
- `crm.read` (unidade; já existia): a lista e o histórico;
- `crm.contact` (unidade, nova; exige `crm.read`): o registro do contato.

As duas **não são sensíveis**: a Recepção, de MFA opcional, trabalha a lista, e os papéis sem MFA não recebem permissão sensível. Em compensação, a lista mostra só as doses a tomar (sem histórico e sem CPF), a leitura pede o token CSRF e é auditada (ADR-0017).

O seed dá as duas à Recepção e ao Gerente das redes existentes.

**Menu:** o item "CRM" deixa de ser "Em breve" para quem tem `crm.read`.

**Testes obrigatórios:**
- **consentimento:**
  - só entra quem tem consentimento vigente da finalidade certa;
  - a revogação tira a pessoa na hora;
  - no menor, o contato é o responsável que autorizou;
- **listas:**
  - a dose estornada volta a contar como não tomada;
  - quem já comprou a dose sai das oportunidades e entra nas doses compradas;
  - a janela de 30 dias;
- **"não quer mais receber"** revoga a finalidade;
- **escopo:**
  - outra unidade não vê;
  - outro tenant não vê (matriz de isolamento);
- **auditoria** sem nomes;
- **desempenho** com 5 mil pessoas.

### 3.2 Modo B — Mensagens automáticas (esboço; depois de C1, C5, C6 e C8)

- **Oportunidades:**
  - uma consulta por unidade cruza a situação vacinal (`vaccinationStatus`) com o consentimento vigente (finalidade e canal);
  - nada é gravado até alguém agir.
- **Fila de mensagens (`message_outbox`):**
  - cada mensagem guarda pessoa, modelo, versão do modelo, consentimento usado, unidade e situação (na fila, enviada, entregue, lida, falhou ou recusada);
  - só inclusão, com idempotência por pessoa, dose e campanha;
  - ninguém recebe a mesma oferta duas vezes no período (C6).
- **Adaptador do canal:** no mesmo padrão da consulta de CPF (ADR-0012), com um simulado fora de produção, um desligado e o real, e um limite de envio por hora e por dia.
- **Webhook:**
  - assinatura conferida, para status e respostas;
  - "SAIR" revoga o consentimento do canal na hora (M02).
- **Modelos de mensagem:** versionados e aprovados pelo jurídico, com variáveis só de nome, vacina, dose e unidade.
- **Painel:** enviadas, respostas, revogações e doses aplicadas depois de uma mensagem (conversão), sem dado de saúde em relatório agregado.
- **Permissão nova:** `crm.campaigns.manage` (rede, sensível). `crm.read` e `crm.contact` já vêm do modo A.

## 4. Decisões do proprietário (com o jurídico)

| # | Decisão | Recomendação do Claude |
|---|---|---|
| C1 | Canal e número: WhatsApp oficial pela Meta direto ou por um parceiro? Um número da rede ou um por unidade? | Meta direto (menor custo, sem intermediário); um número da rede, com a unidade na mensagem |
| C2 | Por onde começar: lista de oportunidades (A), mensagens automáticas (B) ou chatbot (C)? | A primeiro; B só com lembretes; C depois da agenda (M07) |
| C3 | IA generativa no chatbot? | Não na primeira versão: menus e atendimento humano |
| C4 | Termo de consentimento novo, citando o uso do histórico de vacinas para lembretes e ofertas | Sim, redigido pelo jurídico, e pedido no balcão e no primeiro contato |
| C5 | Quem atende quando a pessoa responde? | A recepção da unidade da última aplicação, no horário da unidade |
| C6 | Limites: quantas mensagens por pessoa por mês, horários e repetição da mesma oferta | No máximo 2 por mês, das 8h às 20h, a mesma dose no máximo a cada 30 dias |
| C7 | Preço na mensagem? | Não, até o jurídico validar (publicidade de imunobiológico) |
| C8 | Contratar a API do WhatsApp (serviço pago) | Só depois de C1–C7 e do modo A em uso |

**Respostas do proprietário em 22/11/2026:**

| # | Decisão |
|---|---|
| C2 | Começar pela **lista de oportunidades** (modo A) |
| C3 | **Com IA desde o início** na conversa. Exige contrato de operador com o fornecedor de IA (LGPD), cuidado com a transferência internacional e o mínimo de dado de saúde no prompt |
| C4 | **O Claude faz a minuta** do termo novo e o jurídico aprova antes do uso |
| C7 | **Com preço** nas mensagens e na lista. O jurídico deve conferir os modelos, pelas regras de propaganda de imunobiológicos |
| C1, C5, C6 e C8 | Pendentes, para quando o modo B entrar |

**Decisões do modo A (seção 3.1), aprovadas pelo proprietário em 22/11/2026, todas como recomendadas:**

| # | Decisão | Recomendação do Claude |
|---|---|---|
| C9 | Em qual unidade a pessoa aparece? | Na da última aplicação; senão, na da última venda; senão, na do cadastro |
| C10 | Depois de um contato, quando a pessoa volta para a lista? | Em 30 dias |
| C11 | Quem trabalha a lista? | Recepção e Gerente da unidade |
| C12 | Doses compradas e ainda não aplicadas entram na lista, com o consentimento de lembretes que já existe? | Sim, numa lista à parte das ofertas |

## 5. Dependências e ordem sugerida

1. O RT valida as regras da situação vacinal (ADR-0014) e as linhas do cartão.
2. O jurídico valida o termo de consentimento (C4) e os modelos (C7).
3. **Modo A**: lista de oportunidades no CRM. É código sem serviço pago e pode vir logo depois das decisões C2 e C4.
4. M07 Agendamentos, para o chatbot poder marcar.
5. **Modo B**, com a contratação (C8); depois, o **modo C**.
