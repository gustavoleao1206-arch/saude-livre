# Etapa 5 — M08 Registro de aplicações (Fase A, análise)

> **Situação:** análise iniciada em 21/11/2026, a pedido do proprietário ("comece o módulo aplicações"). A Fase B (arquitetura) e o código começam depois das decisões da seção 4.
>
> **Etapa 5 no ROADMAP:** M07 Agendamentos + M08 Registro de aplicações. Este documento trata do M08. A agenda (M07) entra depois, ou junto, conforme a decisão D1.

## 1. Objetivo

Registrar cada vacina aplicada, com rastreabilidade completa, do direito de dose ao lote e ao profissional:
- quem recebeu e qual dose;
- qual vacina, apresentação, lote e validade;
- via e local de aplicação, quem aplicou, onde e quando.

**O que a aplicação faz:**
- consome o **direito de dose** criado na venda (M05) e baixa o **estoque** do lote (M04, FEFO);
- gera o **comprovante** (caderneta) para a pessoa;
- alimenta o envio obrigatório ao Ministério da Saúde (seção 2.5).

## 2. Fase A — Análise

### 2.1 Dentro do escopo

| # | Item | Como |
|---|---|---|
| 1 | **Fila de aplicação** | Na unidade, as pessoas com direito de dose pendente para aplicar agora (fluxo A da venda) ou com dose de hoje |
| 2 | **Triagem pré-vacinal** | Perguntas padronizadas antes de aplicar: febre, alergias, gestação, imunossupressão, vacinas recentes. As respostas ficam no registro. Uma resposta de risco exige confirmação do profissional e motivo |
| 3 | **Registro da aplicação** | Paciente, direito de dose, vacina, apresentação e **lote** (sugerido pelo FEFO, não vencido e não bloqueado), dose (1ª, 2ª, 3ª, reforço, única), via, local anatômico, data e hora, vacinador e unidade |
| 4 | **Baixa de estoque** | Uma dose do lote, no livro-razão de estoque (ADR-0010). Frasco multidose: controle do frasco aberto e da validade depois de aberto (`openVialHours` da apresentação) |
| 5 | **Direito de dose** | Passa a **aplicado** e guarda a unidade de aplicação (`applicationUnitId`) |
| 6 | **Comprovante** | Caderneta de vacinação da pessoa (histórico e próxima dose sugerida), para imprimir ou enviar |
| 7 | **Correção e estorno** | Erro de registro: estorno com motivo, por outra pessoa (controle duplo), sem apagar. O estoque volta pelo estorno |
| 8 | **ESAVI** | Registro de evento adverso pós-vacinação, ligado à aplicação, com a gravidade. A notificação oficial (e-SUS Notifica) fica como passo orientado na tela, até haver integração (D4) |
| 9 | **Histórico externo** | Doses tomadas fora da rede, lançadas a partir da caderneta, marcadas como "declaradas" e sem baixa de estoque |
| 10 | **Aprazamento** | Próxima dose sugerida pelo esquema da vacina (intervalo mínimo). É só sugestão na Etapa 5; a agenda (M07) a transforma em agendamento |
| 11 | **Faturamento da empresa** | Doses aplicadas a funcionários de empresa cliente, para o faturamento pós-pago (decisão 8 da Etapa 4) |

### 2.2 Fora do escopo (desta etapa)

- Agenda e reserva de estoque: M07 (D1).
- Aplicação em outra unidade, repasse entre unidades e CNPJs: Etapa 7 (M10).
- Integração automática com a RNDS e o e-SUS Notifica: D3 e D4. A arquitetura já deixa o registro no formato exigido.
- Vacinação domiciliar e extramuros, com estoque móvel: avaliar depois.
- Prescrição médica e prontuário clínico geral: fora do CRM.

### 2.3 Quem faz o quê (proposta)

| Papel | Triagem e aplicação | Estorno | ESAVI | Comprovante |
|---|---|---|---|---|
| **Vacinador** (papel novo: enfermeiro ou técnico de enfermagem) | ✅ na unidade | pede | registra | ✅ |
| Responsável técnico (enfermeiro RT) | ✅ | ✅ aprova | ✅ | ✅ |
| Gerente | — | — | vê | ✅ |
| Recepção / Caixa | — | — | — | ✅ |

O vacinador precisa do número do conselho (COREN) no cadastro do usuário.

### 2.4 Regras de negócio (a confirmar com o RT)

1. **Lote:**
   - só de lote disponível na unidade, não vencido e não bloqueado (recolhimento do M04);
   - a sugestão é a validade mais próxima (FEFO);
   - outro lote exige motivo.
2. **Direito de dose:**
   - a aplicação consome um direito pendente da mesma vacina e da mesma pessoa;
   - sem direito, não aplica: é preciso vender antes, ou é cortesia com a alçada da Etapa 4.
3. **Intervalo mínimo:** dose antes do intervalo mínimo do esquema pede confirmação do profissional, com motivo.
4. **Idade:** fora da faixa licenciada (uso off label), confirmação com motivo. A SBIm cita o uso off label como possível, com critério médico.
5. **Horário e fuso:** o horário da aplicação é o da unidade.
6. **Imutabilidade:** registro aplicado só se corrige por estorno com motivo; o livro-razão de estoque só recebe INSERT.
7. **Frasco multidose:** ao abrir, conta a validade depois de aberto; passada a validade, a sobra vira perda (M04).

### 2.5 Base legal e regulatória (a validar com o RT e o jurídico)

- **RDC Anvisa nº 197/2017 (serviços de vacinação):** registro das vacinas aplicadas no comprovante da pessoa e no sistema de informação do Ministério da Saúde, responsável técnico, conservação e notificação de eventos adversos. Pendência já registrada no ROADMAP ("antes da etapa 5").
- **RNDS:** o envio do Registro de Imunobiológico Administrado é feito no padrão FHIR da RNDS, com o credenciamento do estabelecimento (CNES) e certificado digital. É a forma de cumprir o registro no sistema do Ministério da Saúde (D3).
- **LGPD:** a aplicação é **dado de saúde** (art. 11).
  - **Base legal:** tutela da saúde, por profissional de saúde (art. 11, II, f).
  - **Acesso:** só por quem atende.
  - **Exposição:** nada em logs nem em URL.
  - **Relatório de impacto (RIPD):** antes de dados reais.
- **Guarda:** os registros de saúde têm prazo longo de guarda (a Lei nº 13.787/2018 fala em 20 anos para o prontuário). O jurídico define o prazo do registro de aplicação (D6).
- **Lista de vacinados enviada à empresa cliente:** base legal pendente (decisão 10 da Etapa 4).

### 2.6 Integrações com os módulos prontos

- **M02 Pacientes:** pessoa e responsável legal. Menor de idade aplica com o responsável presente, registrado na aplicação.
- **M03 e M04 Catálogo e estoque:** vacina, apresentação, lote, FEFO, bloqueio, recolhimento e frasco aberto.
- **M05 Vendas:** direito de dose e cortesia.
- **M06 Financeiro:** faturamento pós-pago da empresa.
- **Catálogo SBIm 2026/2027:** as 26 vacinas já importadas. Os esquemas de dose (número de doses e intervalos) entram como dado do catálogo (D5).

## 3. Fase B — Arquitetura (esboço; fecha depois das decisões)

- **Tabelas:**
  - `vaccine_applications`: aplicação, imutável, com estorno;
  - `application_screenings`: respostas da triagem;
  - `adverse_events`: ESAVI;
  - `external_doses`: histórico declarado;
  - `vaccine_schedules`: esquema por vacina.
- **RLS e acesso:** todas com `tenant_id` e RLS; acesso pela unidade do vínculo; a aplicação é **dado de saúde cifrado** quando tiver texto livre (ADR-0009).
- **Transação:** aplicação, baixa de estoque e direito de dose numa transação só, com `Idempotency-Key` e lock do lote e do direito.
- **Auditoria:** quem viu e quem registrou; leitura do histórico de saúde auditada, como o "mostrar completo" do M02.
- **RNDS:** o registro guarda os campos do Registro de Imunobiológico Administrado desde já, e o envio entra numa fila com novas tentativas, quando a D3 for decidida.
- **Telas (Codex):**
  - fila da unidade;
  - triagem e aplicação em poucos passos, inclusive no tablet;
  - caderneta da pessoa;
  - estorno e ESAVI.

## 4. Decisões do proprietário

| # | Decisão | Recomendação do Claude |
|---|---|---|
| D1 | Fazer o M07 (agenda) junto com o M08, ou o M08 primeiro? | **M08 primeiro.** A aplicação imediata (fluxo A) já funciona com o direito de dose, e a agenda vem em seguida |
| D2 | Quem é o **responsável técnico** que valida as regras (triagem, intervalos, multidose, ESAVI)? | Indicar o enfermeiro RT antes da Fase B; as perguntas da triagem precisam da assinatura dele |
| D3 | **RNDS:** integrar já na Etapa 5 ou registrar no formato e enviar depois? | Registrar no formato desde já e integrar logo depois. A integração exige credenciamento, CNES e certificado, que dependem do proprietário |
| D4 | **ESAVI:** só o registro interno, com orientação para notificar no e-SUS Notifica, ou integração? | Registro interno + orientação na Etapa 5 |
| D5 | **Esquemas de dose:** usar o calendário SBIm 2026/2027 como referência dos intervalos e do número de doses? | Sim, revisado pelo RT, como dado do catálogo |
| D6 | **Prazo de guarda** dos registros de aplicação | Definir com o jurídico; até lá, não apagar nada |
| D7 | Papel **Vacinador** novo, com o COREN obrigatório | Sim |
