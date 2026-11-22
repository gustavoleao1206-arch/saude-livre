# Etapa 9 — M11 CRM comercial: chatbot e ofertas pelo cartão de vacinas (Fase A, análise)

> **Situação:** análise feita em 22/11/2026, a pedido do proprietário: "O cartão será usado como registro das vacinas que o cliente já tomou e o que poderemos oferecer no chatbot". Ele aprovou a análise ("pode seguir").
>
> **Decisões C2, C3, C4 e C7 respondidas em 22/11 (seção 4).** O código do modo A espera o termo de consentimento aprovado pelo jurídico. Elas envolvem serviço pago, uso de dado de saúde para oferta e regras de publicidade em saúde.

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

## 3. Fase B — Arquitetura (esboço; fecha depois das decisões)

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
- **Permissões novas:** `crm.read`, `crm.campaigns.manage` (rede, sensível) e `crm.contact` (unidade, para a lista de oportunidades).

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

## 5. Dependências e ordem sugerida

1. O RT valida as regras da situação vacinal (ADR-0014) e as linhas do cartão.
2. O jurídico valida o termo de consentimento (C4) e os modelos (C7).
3. **Modo A**: lista de oportunidades no CRM. É código sem serviço pago e pode vir logo depois das decisões C2 e C4.
4. M07 Agendamentos, para o chatbot poder marcar.
5. **Modo B**, com a contratação (C8); depois, o **modo C**.
