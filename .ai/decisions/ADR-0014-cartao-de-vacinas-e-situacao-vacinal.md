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

## Atualização de 05/12/2026: a carteira do adulto (contratos 0.45.0, T-0070)

**O pedido.** O proprietário mandou o PDF do modelo impresso da carteira do adulto ("CADERNETA ADULTO - SAUDE LIVRE",
agora em `docs/modelos/carteira-vacinas-adulto.pdf`) com as palavras "melhore a caderneta dos pacientes coloque
exatamente esta".

**O modelo.** O cartão passa a ter dois modelos (`VACCINATION_CARD_MODELS`):
- **Infantil:** o de 22/11, sem mudança.
- **Adulto:** o novo (`vaccination-card-adult.ts`), uma faixa dobrável de 280 × 88 mm.
  - **A frente** tem a grade de 6 colunas (dTpa/dT, Pneumo, Meningo B, Meningo ACWY e duas Outras) e a capa (Nome e
    Data de nascimento).
  - **O verso** tem a grade de 9 colunas (Hepatite A, Hepatite B, Tríplice Viral, Varicela, Febre Amarela, Herpes
    Zóster, Dengue, Influenza e HPV).
  - **Cada espaço** tem Data, Lote, Unid. e Ass., sem dose nem laboratório.

**As decisões.**
1. **A tela abre no adulto a partir de 18 anos** (`ADULT_AGE`), e no infantil abaixo disso e sem a data de nascimento.
   A pessoa pode trocar na tela, e a impressão segue a escolha. Assim, nenhum menor perde o cartão infantil, e o
   adolescente que já toma as vacinas do adulto pode imprimir a carteira do adulto.
2. **A coluna vem da linha do catálogo** (`cardGroup`), como no infantil.
   - **Pneumo** recebe as conjugadas e a 23-valente.
   - **As duas "Outras"** recebem as linhas sem coluna (BCG, hexa/penta, rotavírus, DTPa + IPV, VSR, COVID-19 e
     campanha) e as vacinas sem linha.
   - **O catálogo não muda.**
3. **No adulto, a dose não escolhe o espaço:** as doses entram pela data, porque o impresso não tem a dose no espaço.
   O que não cabe vai para "Outras vacinas", como no infantil.
4. **O "Adicionar" pelo espaço vazio passa a usar um alvo comum aos dois modelos** (`VaccinationCardTarget`): as linhas
   aceitas, a dose sugerida e o nome e a linha da vacina fora do catálogo. O infantil continua idêntico.
5. **A capa usa o recorte da capa do próprio PDF** (`public/brand/carteira-vacinas-adulto-capa.jpg`, com a marca e o
   título), com o nome e a data por cima das linhas. O quadro branco fica em branco, como no impresso.
   - A marca é a da rede Saúde Livre: a única rede no ar.
   - Outra rede com marca própria precisará do seu recorte.

**A validar:** as colunas e o número de espaços seguem o impresso e ficam a validar pelo responsável técnico, como as
linhas do infantil.
