# ADR-0014 — Cartão de vacinas: doses de outro local e situação vacinal

- **Status:** aceito (22/11/2026)
- **Contexto do pedido:** em 22/11 o proprietário definiu: "O cartão será usado como registro das vacinas que o cliente já tomou e o que poderemos oferecer no chatbot".
- **Relacionados:** ADR-0013 (registro de aplicação), `.ai/architecture/M08-aplicacoes.md` (itens 9 e 10, decisão D5), T-0022 (aba do cartão).

## Contexto

O cartão de vacinas (T-0022) mostrava só o que a rede aplicou. Para ser o registro completo da pessoa e a base do que o chatbot vai oferecer (módulo 11, ainda não aprovado), faltavam duas partes já previstas no M08 aprovado:
- o **histórico externo**: doses tomadas fora da rede;
- o **aprazamento**: o que falta tomar, pelos esquemas da SBIm.

## Decisão

### 1. Doses de outro local (`external_doses`)

- **Quem registra:** a atendente lança do cartão antigo, do registro do SUS (Meu SUS Digital) ou da declaração da pessoa. É preciso `applications.write` na unidade.
- **O que se guarda:**
  - vacina do catálogo ou nome informado;
  - linha do cartão;
  - dose e data;
  - local (rede pública, outra clínica, exterior, outro) e nome do local;
  - lote e fabricante, opcionais;
  - de onde veio a informação.
- **Regras:**
  - sem estoque e sem direito de dose;
  - a data não pode ser futura nem anterior ao nascimento;
  - com vacina do catálogo, valem o nome, a linha e as linhas cobertas da vacina.
- **Só inclusão:** a correção é a **anulação**, uma vez, com motivo cifrado (ADR-0009). Uma guarda no banco garante que a única mudança possível é a anulação, pela pessoa da sessão, e que nada é excluído.
- **Alcance:** a dose vale para a pessoa na rede toda, porque o cadastro é único. Quem tem `applications.read` em alguma unidade lê.
- **Dado de saúde:** nada em URL nem em log. A auditoria guarda a dose, o local e a origem (`external_dose.recorded` e `external_dose.voided`), nunca o motivo.

### 2. Vacinas combinadas (`vaccines.also_covers`)

- **O campo:** a vacina do catálogo diz que outras linhas do cartão ela cobre nos esquemas.
  - hexavalente → Hepatite B;
  - tetraviral → Varicela;
  - hepatites A e B → as duas.
- **Onde aparece:** no cartão, a dose fica na linha da vacina (`card_group`). Na situação vacinal, ela conta para todas as linhas que cobre.
- **No banco de desenvolvimento:** o `catalog:import-vaccines` preenche as 26 SBIm.

### 3. Situação vacinal (o que falta tomar)

- **As regras:** ficam nos contratos (`vaccination-schedule.ts`), como **dados versionados em código** (`VACCINATION_SCHEDULE_VERSION`), tirados dos Calendários SBIm 2026/2027 para pessoas sem condição especial e só com as vacinas dos serviços privados.
- **O que a regra devolve:** é uma função pura. Para cada linha, a próxima dose, com a data a partir da qual pode ser tomada ("pode tomar agora" ou "próximas doses"). Ela usa:
  - a idade recomendada;
  - o intervalo mínimo desde a dose anterior;
  - as faixas de idade (por exemplo, o rotavírus só até 3 meses e 15 dias);
  - as doses periódicas (gripe anual, dTpa de 10 em 10 anos).
- **Uma regra só:** a API calcula no dia da unidade. A mesma função vai servir ao chatbot.
- **Desvio do M08:** o documento previa uma tabela `vaccine_schedules` editável pelo responsável técnico. Na v1, as regras ficam em código, revisadas pelo RT pelo documento, e só uma nova versão muda as sugestões. A tabela editável fica para quando o RT pedir ajustes frequentes.
- **Fora da v1 (o profissional avalia):**
  - gestantes, comorbidades e situações ocupacionais ou epidemiológicas;
  - esquemas de resgate de crianças maiores (pneumocócica e meningocócica B depois dos 2 anos);
  - vacinas só da rede pública: BCG, covid-19 e hepatite B depois do nascimento.
- **Sugestão, não prescrição:** a tela mostra sempre "Sugestão pelo calendário SBIm para pessoas sem condições especiais. Não substitui a avaliação do profissional".

### 4. Uma leitura para o cartão inteiro

`GET /patients/:id/vaccination-record` devolve as aplicações, as doses de outro local e a situação vacinal numa só leitura auditada (`application.history_viewed`, com a contagem das duas listas). A aba do cartão passa a usar essa rota.

## Alternativas descartadas

- **Regras na tela:** duplicaria a regra no chatbot e tiraria o controle do backend.
- **Esquema por vacina comercial em vez de por linha do cartão:** as combinadas e as trocas de marca quebrariam a contagem das doses. A linha, com as linhas cobertas, é a unidade clínica que o cartão já usa.
- **Excluir a dose de outro local errada:** perderia a trilha. A anulação fica no histórico.

## Consequências

- **Validação:** o responsável técnico valida as regras (`VACCINATION_SCHEDULE_RULES`) junto com a triagem e as linhas do cartão.
- **Chatbot (módulo 11):** vai ler a situação vacinal pela mesma função. Antes de oferecer, o módulo precisa de consentimento específico e das decisões do proprietário (`.ai/architecture/M11-chatbot.md`).
