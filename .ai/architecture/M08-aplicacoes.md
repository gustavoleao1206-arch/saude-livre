# Etapa 5 — M08 Registro de aplicações (Fase A, análise)

> **Situação:** análise iniciada em 21/11/2026, a pedido do proprietário ("comece o módulo aplicações"). Decisões D1–D7 aprovadas no mesmo dia ("aprovo"). A Fase B está na seção 3. A triagem e os intervalos entram como **dados configuráveis**, com a lista inicial marcada "a validar pelo RT" (D2).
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
| 1 | **Fila de aplicação** | Na unidade, as pessoas com direito de dose pendente para aplicar agora (fluxo A da venda) ou com dose de hoje. Lida por `GET /dose-entitlements`, que aceita `applications.write` sem `sales.read` (ADR-0013 §4) |
| 2 | **Triagem pré-vacinal** | Perguntas padronizadas antes de aplicar: febre, alergias, gestação, imunossupressão, vacinas recentes. As respostas ficam no registro. Uma resposta de risco exige confirmação do profissional e motivo |
| 3 | **Registro da aplicação** | Paciente, direito de dose, vacina, apresentação e **lote** (sugerido pelo FEFO, não vencido e não bloqueado), dose (1ª, 2ª, 3ª, reforço, única), via, local anatômico, data e hora, vacinador e unidade |
| 4 | **Baixa de estoque** | Uma dose do lote, no livro-razão de estoque (ADR-0010). Frasco multidose: controle do frasco aberto e da validade depois de aberto (`openVialHours` da apresentação) |
| 5 | **Direito de dose** | Passa a **aplicado** e guarda a unidade de aplicação (`applicationUnitId`) |
| 6 | **Comprovante** | Caderneta de vacinação da pessoa (histórico e próxima dose sugerida), para imprimir ou enviar. **Cartão de vacinas** (22/11, pedido do proprietário, T-0022): aba na ficha do paciente no modelo impresso da rede (A4). A linha de cada vacina é um atributo do catálogo (`vaccines.card_group`, `VACCINE_CARD_GROUPS`), e o encaixe das doses é `placeOnVaccinationCard` (contratos 0.9.0). As linhas ficam a validar pelo responsável técnico |
| 7 | **Correção e estorno** | Erro de registro: estorno com motivo, por outra pessoa (controle duplo), sem apagar. O estoque volta pelo estorno |
| 8 | **ESAVI** | Registro de evento adverso pós-vacinação, ligado à aplicação, com a gravidade. A notificação oficial (e-SUS Notifica) fica como passo orientado na tela, até haver integração (D4) |
| 9 | **Histórico externo** | Doses tomadas fora da rede, lançadas a partir da caderneta, marcadas como "declaradas" e sem baixa de estoque. **Feito em 22/11** (ADR-0014, `external_doses`, contratos 0.10.0): entram no cartão com o selo "Outro local" e na situação vacinal |
| 10 | **Aprazamento** | Próxima dose sugerida pelo esquema da vacina (intervalo mínimo). É só sugestão na Etapa 5; a agenda (M07) a transforma em agendamento. **Feito em 22/11** (ADR-0014): a situação vacinal (`vaccinationStatus`, regras SBIm v1 em código, a validar pelo RT) mostra o que pode tomar agora e as próximas doses; é a base das ofertas do chatbot (módulo 11) |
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

## 3. Fase B — Arquitetura

### 3.1 Modelo de dados (todas as tabelas com `tenant_id`, RLS e FORCE)

| Tabela | O que guarda | Escrita |
|---|---|---|
| `vaccine_schedules` | Esquema por vacina: número de doses, intervalo mínimo entre elas, reforço e faixa de idade licenciada (a validar pelo RT; base SBIm 2026/2027, D5) | Rede (`catalog.manage`) |
| `screening_questions` | Perguntas da triagem, versionadas: texto, tipo (sim/não), resposta de risco e se a resposta de risco bloqueia ou só pede confirmação | Rede (`clinical.configure`); a versão usada fica na aplicação |
| `vaccine_applications` | A aplicação: paciente, responsável presente (menor), direito de dose, vacina, apresentação, lote, número da dose, via, local anatômico, data e hora da unidade, vacinador (usuário + COREN no momento), unidade e CNPJ, versão da triagem, alertas confirmados (intervalo, idade, lote fora do FEFO) e motivo | Só INSERT; estorno por linha nova |
| `application_screenings` | As respostas da triagem daquela aplicação | Só INSERT, junto com a aplicação |
| `application_reversals` | Estorno: quem pediu, quem aprovou (outra pessoa), motivo e o movimento de estoque que devolveu a dose | Só INSERT |
| `adverse_events` | ESAVI: aplicação, início dos sintomas, gravidade (não grave / grave), descrição cifrada (ADR-0009), conduta, se foi notificado oficialmente e quando | INSERT + atualização da notificação |
| `external_doses` | Doses declaradas fora da rede: vacina, data, local informado, foto ou dados da caderneta, sem lote obrigatório e sem estoque | INSERT; correção por inativação |
| `open_vials` | Frasco multidose aberto: lote, unidade, aberto em, validade depois de aberto, doses usadas | INSERT + baixa da sobra como perda (M04) |

**Situações do direito de dose:** `pending → applied` (ou `reserved → applied` quando o M07 existir). O estorno volta a `pending`.

### 3.2 ADR-0013 — Registro de aplicação (proposta)

Ver `.ai/decisions/ADR-0013-registro-de-aplicacao.md`. Em resumo:
1. **Uma transação** faz tudo:
   - trava o direito de dose (`FOR UPDATE`) e o lote;
   - grava a aplicação e as respostas da triagem;
   - chama `stock_post('consume', …)` com a referência da aplicação;
   - marca o direito de dose como aplicado.
   Tudo com `Idempotency-Key`.
2. **Guardas no banco:** um gatilho confere que o lote é da vacina do direito, que o direito está pendente e é da mesma pessoa, e que a unidade é a do vínculo. O `stock_post` já recusa lote vencido, bloqueado ou sem saldo.
3. **Imutável:** aplicação e triagem só recebem INSERT (como os livros-razão). O estorno grava `application_reversals` e um movimento de estoque `reversal`, com controle duplo no banco.
4. **Dado de saúde:**
   - leitura do histórico da pessoa auditada (como o "mostrar completo" do M02);
   - texto livre cifrado;
   - nada em log nem em URL;
   - acesso só por quem tem vínculo com a unidade, mais o próprio responsável técnico da rede.
5. **RNDS (D3):** a aplicação guarda desde já os campos do Registro de Imunobiológico Administrado. O envio entra depois por uma fila (`rnds_outbox`), sem mudar a aplicação.

### 3.3 Permissões novas

- `applications.write`: aplicar e registrar ESAVI, na unidade (papel **Vacinador**, D7).
- `applications.reverse`: aprovar estorno, na unidade (responsável técnico).
- `applications.read`: ver o histórico de saúde, na unidade (vacinador, RT e gerente).
- `clinical.configure`: perguntas da triagem e esquemas, na rede (RT).

O papel Vacinador é novo e exige o COREN no usuário (campo novo `professional_registry`, com conselho, número e UF).

### 3.4 Organização e testes obrigatórios

- **Módulo `applications`** na API: fila da unidade, triagem, aplicação, estorno, ESAVI, histórico e caderneta.
- **Contratos `0.8.0`** antes das telas (fase C).
- **Testes:**
  - aplicação consome o direito e o estoque juntos, ou nada;
  - dupla aplicação simultânea do mesmo direito: só uma passa;
  - lote vencido, bloqueado ou de outra vacina: recusado na API e no banco;
  - estorno por outra pessoa;
  - matriz de isolamento com as rotas novas;
  - leitura auditada.

### 3.5 Telas (Codex, fase F)

- Fila da unidade.
- Triagem e aplicação em poucos passos, também no tablet:
  - perguntas, depois lote (FEFO), depois via e local, depois confirmar;
  - alertas de intervalo e idade com motivo.
- Caderneta da pessoa, para imprimir.
- Estorno, ESAVI e configuração da triagem e dos esquemas.

### 3.6 Plano de execução

1. **C-16:** contratos 0.8.0 e OpenAPI.
2. **Banco e API:**
   - migrações e ADR-0013;
   - permissões e papel Vacinador;
   - aplicação transacional, estorno e ESAVI;
   - lista inicial da triagem e dos esquemas, marcada "a validar pelo RT".
3. **T-0021 (Codex):** telas.
4. **C-17:** E2E de ponta a ponta e roteiro "Testar a Etapa 5".
5. **Homologação:** pelo proprietário e pelo RT.

## 4. Decisões do proprietário (aprovadas em 21/11/2026: "aprovo")

| # | Decisão | Recomendação do Claude |
|---|---|---|
| D1 | Fazer o M07 (agenda) junto com o M08, ou o M08 primeiro? | **M08 primeiro.** A aplicação imediata (fluxo A) já funciona com o direito de dose, e a agenda vem em seguida |
| D2 | Quem é o **responsável técnico** que valida as regras (triagem, intervalos, multidose, ESAVI)? | Indicar o enfermeiro RT antes da Fase B; as perguntas da triagem precisam da assinatura dele |
| D3 | **RNDS:** integrar já na Etapa 5 ou registrar no formato e enviar depois? | Registrar no formato desde já e integrar logo depois. A integração exige credenciamento, CNES e certificado, que dependem do proprietário |
| D4 | **ESAVI:** só o registro interno, com orientação para notificar no e-SUS Notifica, ou integração? | Registro interno + orientação na Etapa 5 |
| D5 | **Esquemas de dose:** usar o calendário SBIm 2026/2027 como referência dos intervalos e do número de doses? | Sim, revisado pelo RT, como dado do catálogo |
| D6 | **Prazo de guarda** dos registros de aplicação | Definir com o jurídico; até lá, não apagar nada |
| D7 | Papel **Vacinador** novo, com o COREN obrigatório | Sim |
