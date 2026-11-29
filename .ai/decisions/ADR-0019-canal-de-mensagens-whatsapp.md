# ADR-0019 — Canal de mensagens do serviço pelo WhatsApp: simulado, desligado ou oficial

- **Status:** aceito (23/11/2026)
- **Contexto do pedido:** AG4 do M07 (23/11/2026): a confirmação vai por envio automático pelo **WhatsApp oficial**. O código usa um emissor simulado até a contratação do serviço, que volta ao proprietário com o custo.
- **Documento:** `.ai/architecture/M07-agendamentos.md`, seção 3.4.
- **Contratos:** 0.13.0 (`appointments.ts`: modelos, situações, respostas e modos).
- **Uso seguinte:** o M11 modo B (mensagens automáticas do CRM) e o modo C (chatbot) vão usar este canal.

## Decisão

### 1. Adaptador com três modos, como o emissor fiscal (ADR-0015)

| `WHATSAPP_PROVIDER` | Quando | O que faz |
|---|---|---|
| `simulated` | Padrão fora de produção; **recusado em produção** | "Envia" na hora com o id `sim-<mensagem>`; nada sai da máquina. Recusa números que terminam em 0000, para testar a falha |
| `disabled` | Padrão em produção | A fila não roda e o webhook responde como rota inexistente |
| `meta` | Só com a contratação aprovada pelo proprietário | A API de nuvem do WhatsApp. Exige `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET` e `WHATSAPP_VERIFY_TOKEN` no ambiente do servidor; nenhum valor no repositório |

### 2. Modelos fixos, sem dado de saúde

- Três modelos de "utilidade", para a aprovação da Meta (`WHATSAPP_TEMPLATES`): confirmação da véspera (botões "Confirmar", "Preciso remarcar" e "Não quero receber"), aviso de remarcação e aviso de cancelamento.
- Os quatro parâmetros: o primeiro nome da pessoa vacinada, a unidade, a data e a hora. Sem CPF, sem vacina, sem texto livre.
- A mensagem do menor vai para o responsável legal (o primeiro vínculo legal efetivo).
- Base legal: execução do contrato (art. 7º, V), com direito de oposição (a confirmar pelo jurídico, junto com os termos do M11).

### 3. Fila só de inclusão

- `outbound_messages` guarda o modelo, quem recebe e a janela (`not_before`, `expires_at`). O texto é montado na hora do envio e nunca é gravado.
- `outbound_message_events` guarda cada passo: `attempt`, `sent` (o id do provedor e o HMAC do número), `retry`, `failed`, `delivered`, `read`, `cancelled` (com o motivo) e `reply` (só o código da resposta). A situação é o último evento; a falha vence tudo, e o envio vence o "não enviada" gravado enquanto a mensagem saía.
- A cada 30 segundos, por rede, sob uma trava consultiva por rede: reserva até 20, só das 8h às 20h no fuso da unidade; confere de novo (horário válido para o modelo, pessoa ativa, com WhatsApp e sem oposição); envia fora da transação; grava o resultado. Erros passageiros esperam 1, 5, 15 e 60 minutos; depois de 5 tentativas, falha definitiva, que vai para a lista da recepção.
- Uma mensagem de cada modelo por agendamento (índice único); cada marca uma vez.

### 4. Webhook só no modo real, com a assinatura conferida

- `GET /webhooks/whatsapp`: a verificação da inscrição (token comparado em tempo constante).
- `POST /webhooks/whatsapp`: confere `X-Hub-Signature-256` (HMAC-SHA256 do **corpo cru**, lido por `express.raw` só nesta rota) antes de qualquer efeito. A rota é pública e fica fora do CSRF (servidor a servidor, sem cookie): a assinatura o substitui. A matriz de isolamento registra a exceção com a justificativa (`semCsrf`).
- **O tenant vem do envio, nunca do corpo:** `outbound_message_by_provider_id` e `outbound_message_by_phone_hash` (SECURITY DEFINER, donas `sl_owner`, com uma política de leitura do dono só dos eventos de envio) devolvem só o tenant e a mensagem. O tratamento segue numa transação do tenant, com o RLS de sempre.
- **Respostas:** "Confirmar" confirma o horário; "Preciso remarcar" marca o pedido para a recepção; "SAIR" (ou o botão) registra a oposição (`service_message_opt_outs`) e deixa "não enviadas" as que ainda não saíram; outra coisa vai para a lista como "respondeu outra coisa". O texto é lido só para reconhecer o "SAIR".
- **"SAIR" digitado sem responder:** chega só com o número. O HMAC do número sem o tenant (`BlindIndex.whatsappPhone`) acha o último envio de cada rede nos últimos 90 dias.
- **O WhatsApp reenvia o webhook:** a mesma resposta (o mesmo id) conta uma vez.
- A assinatura recebida não vai para o log (`REDACT_PATHS`).

## Alternativas descartadas

- **Guardar o texto da mensagem:** dado pessoal sem necessidade; o modelo e os parâmetros bastam.
- **Atualizar a situação na própria mensagem (UPDATE):** o pedido era só inclusão; os eventos dão a história e não deixam apagar uma falha.
- **Guardar o telefone no envio:** o HMAC liga o "SAIR" ao envio sem guardar o número.
- **Webhook sempre ligado:** em simulado ou desligado, uma rota pública a mais sem utilidade.
- **Um provedor intermediário (BSP) agora:** a escolha e o custo são da contratação, com o proprietário.

## Pendências

- **Contratação** (proprietário): custo, verificação da empresa na Meta, aprovação dos três modelos, contrato de operador (LGPD, arts. 37 a 39) e, se o tratamento for fora do Brasil, as garantias do art. 33.
- **Um número por instalação** na v1. Uma rede com número próprio pede a configuração por rede, cifrada.
- **Reativar as mensagens** de quem pediu para sair: com o M11.
