# ADR-0069 — Preencher o sexo que falta pelo primeiro nome

- **Situação:** aceita (18/12/2026), integrada em 23/12/2026 (nasceu com o número 0052, repetido). Mesma família do ADR-0040 (ligar as mães já cadastradas): rotina de manutenção da
  base, na página Importar planilhas, com prévia que não grava e gravação em lotes conferidos.
- **Pedido do proprietário (18/12/2026):** a base importada do SuaERPWeb veio sem o sexo. São ~2.300 cadastros ativos
  com a pendência "Paciente sem o sexo informado", e não havia como resolver em lote: pela tela são ~2.300
  aberturas da edição, que ainda esbarram no limite de cadastros abertos por dia (`patient.usage_limit_reached`).

## Contexto

O sexo é obrigatório no formulário, mas a importação de pacientes (ADR-0033) não traz a coluna, então todo cadastro
importado nasce com `sex` nulo e a pendência `sex_missing`. O campo é usado no cartão de vacinas e sai nos envios ao
DataSUS, então deixar a base inteira em branco não é opção.

Há duas fontes possíveis para esse dado:

1. **A consulta de CPF (ADR-0046/0047/0048)**, que devolve `dadosCadastrais.sexo` da Assertiva. É dado de base
   cadastral, não palpite — mas é uma consulta paga por cadastro, com limite de uso, e preencher a base inteira seria
   ~2.300 consultas novas. **Decisão de custo do proprietário; fora do escopo deste ADR.**
2. **O primeiro nome**, que no Brasil quase sempre determina o sexo. É dedução, não dado — e por isso só entra onde não
   há dúvida e onde ninguém informou nada.

Este ADR adota a 2 como rotina de base, sem fechar a porta para a 1.

## Decisão

### 1. Quem entra na rotina

Só o cadastro que atende a **todas** estas condições:

- `status = 'active'`;
- é paciente (`isPatient`) — a pendência `sex_missing` só existe para paciente;
- `sex` é **nulo**;
- o primeiro nome do nome civil está no dicionário, sem ambiguidade.

**`not_informed` nunca é tocado.** Pelo ADR-0048, "Não informado" é escolha de quem cadastra: é um valor preenchido, não
uma lacuna, e sobrescrevê-lo apagaria uma decisão humana. Também não se toca em quem já tem `female` ou `male`: a rotina
preenche, nunca corrige.

### 2. Como o sexo sai do nome

- O nome civil é normalizado por `normalizePersonName` (minúsculas, sem acento, sem pontuação) e toma-se a **primeira
  palavra**. "Maria José" → `maria`; "José Maria" → `jose`.
- A palavra é procurada no dicionário de `first-name-sex.ts`. Fora do dicionário → `null`, e o cadastro fica como está.
- O dicionário é **lista fechada de nomes inequívocos**, não regra de terminação. "Termina em A é feminino" erra em
  Acácio, Jonas, Elias, Isaías, Lucas, Tobias, Nicola e em boa parte dos nomes indígenas e árabes; a lista fechada erra
  menos e, quando não sabe, não responde.
- **Nome ambíguo fica de fora da lista, de propósito.** Ariel, Darci, Noah, Irani, Elian, Rai, Sami, Alair, Tiê e afins
  são usados nos dois sexos no Brasil. Para esses a rotina não grava nada: a pendência continua e o balcão resolve.

### 3. Prévia e gravação

Igual ao ADR-0040:

- `GET /patients/sex-backfill/preview` devolve **só contagens**, nenhum nome: quantos pacientes ativos estão sem sexo,
  quantos a rotina preencheria como feminino, quantos como masculino e quantos ficam de fora por nome ambíguo ou
  desconhecido. Nada é gravado.
- `POST /patients/sex-backfill` recebe `expectedFillable`, que é o número da prévia que a pessoa viu. Se o número de
  agora for outro, `patient.sex_backfill_changed` (409) e **nada** é gravado.
- A gravação vai em lotes de 50 numa transação por lote, com as linhas travadas por `PatientStore.lock` e **reconferência
  de cada cadastro dentro do lote**: se o sexo deixou de ser nulo entre a prévia e a gravação, o cadastro é pulado
  (`skipped`), nunca sobrescrito.
- Teto de `SEX_BACKFILL_PER_REQUEST` (1.000) por chamada, como nas mães: o resto fica para a chamada seguinte.
- `Idempotency-Key` obrigatória; a resposta só tem contagens, então pode ficar guardada.

### 4. Permissões

As mesmas do ADR-0040 e da importação (ADR-0033): `admin.data.import` de rede (sensível, exige MFA) e `patients.write`
na unidade ativa.

### 5. Auditoria

- Uma linha por cadastro alterado, com a ação `patient.updated` e a mudança do campo `sex`, como qualquer edição —
  é assim que a revisão do cadastro mostra de onde veio o valor. A origem vai em `source: 'first_name'`.
- Uma linha de fecho `patient.sex_backfill_applied`, sem `entityId`, com `expectedFillable`, `filled`, `skipped` e o que
  restou. **Nenhum nome e nenhum dado pessoal nas contagens**, como no ADR-0040.

### 6. O que esta rotina não faz

- Não cria cadastro, não liga responsável, não mexe em nome, data ou documento.
- Não corrige sexo já preenchido — nem o que ela mesma preencheu antes. Correção é pela tela do cadastro.
- Não consulta serviço externo nem sai da rede: é dedução sobre dado que já está no banco.

## LGPD

O sexo é dado pessoal comum (não é dado sensível do art. 5º, II da LGPD) e já consta do cadastro por finalidade
assistencial. A rotina não traz dado novo de fora: deriva de um campo que o próprio titular informou no cadastro.
Prévia, resposta e auditoria de fecho só têm contagens; nome nenhum atravessa a API. O valor gravado é **dedução**, e a
tela precisa deixar isso claro para quem usa — o balcão corrige quando o titular disser outra coisa, e a correção
prevalece porque a rotina nunca sobrescreve campo preenchido.

## Consequências

- Resolve de uma vez a pendência `sex_missing` da base importada, sem ~2.300 aberturas de tela e sem esbarrar no limite
  de consultas a cadastros.
- Fica um resíduo pequeno e explícito (nome ambíguo ou fora do dicionário) para o balcão.
- O dicionário tem 1.213 nomes brasileiros comuns e **não cresce a partir da base** (23/12/2026): o repositório é público, e um nome
  raro ou de grafia única poderia revelar um paciente. Os nomes raros ficam para o balcão.
- Se o proprietário aprovar o custo, a consulta de CPF pode depois corrigir e completar o que sobrar — as duas rotinas
  convivem, porque esta nunca sobrescreve.
