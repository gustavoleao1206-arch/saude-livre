# ADR-0040 — A mãe já cadastrada como responsável legal do menor

- **Situação:** aceita (05/12/2026).
- **Pedido do proprietário (05/12/2026):** "nos cadastros a responsável legal do menor é a mae cadastrada no sistema".
- **Escolha** (resposta de 05/12): **"Ligar a mãe já cadastrada (Recomendado)"**:
  - uma ação do administrador procura, para cada menor sem responsável, o adulto cadastrado com o mesmo nome da mãe
    do cadastro;
  - mostra a prévia: quantos ligam, quantos não têm a mãe cadastrada, quantos são homônimos;
  - liga só depois do "Confirmar", como mãe, responsável legal e financeira;
  - para os demais, no balcão a tela sugere a mãe ou abre o cadastro dela com o nome já preenchido.

## Contexto

A carga inicial (ADR-0023/ADR-0033, 2.364 pacientes em 03/12) gravou o nome da mãe num campo próprio
(`mother_name`, normalizado em `mother_key`), **sem cadastrar a mãe nem o vínculo**: a planilha do SuaERPWeb não
liga as pessoas. Por isso os menores importados ficaram sem responsável legal (pendência `legal_guardian_missing`), e
a aplicação de vacina no menor exige o responsável presente entre os vínculos ativos (`application.guardian_required`).
No balcão a tela diz "Nenhum responsável com vínculo ativo. Atualize o cadastro da pessoa antes de aplicar."

Muitas mães também são pacientes e já estão cadastradas. O nome delas está normalizado em `name_key` pela mesma
função (`normalizePersonName`) que gerou o `mother_key` do filho. Basta comparar as duas colunas, sem tabela nova.

## Decisão

1. **Quem é a mãe provável de um menor** (regra única, usada na ação do administrador e na sugestão do balcão):
   - o menor está **ativo**, é menor de idade hoje (fuso da unidade), **não tem responsável legal efetivo** e tem o
     nome da mãe informado (`mother_key` preenchido e `mother_undeclared` falso);
   - os candidatos são os cadastros cujo `name_key` (nome civil normalizado) é igual ao `mother_key` do menor, fora
     ele mesmo;
   - o candidato é **plausível** quando está ativo, não é do sexo masculino (feminino ou não informado), não é menor
     de idade e, com a data de nascimento informada, nasceu de **12 a 60 anos** antes do menor
     (`MOTHER_AGE_GAP_YEARS`);
   - o resultado (`MotherMatchOutcome`):
     - `linkable`: **um só** candidato plausível, com data de nascimento, que ainda não é responsável ativo do menor,
       não é dependente dele, e o menor tem menos de 4 responsáveis ativos;
     - `mother_not_found`: nenhum cadastro com esse nome;
     - `ambiguous`: **dois ou mais** candidatos plausíveis (homônimos). Nada é ligado por palpite;
     - `mother_missing_birth_date`: um só candidato plausível, sem data de nascimento. O responsável legal precisa
       dela (2.4.2): o cadastro da mãe é completado antes;
     - `not_eligible`: há cadastro com o nome, mas nenhum serve (inativo, masculino, menor, diferença de idade fora
       da faixa) ou o único plausível não pode ser ligado (já é responsável do menor sem ser legal, é dependente dele
       ou o menor já tem 4 responsáveis).
2. **A ação do administrador**, na tela "Importar planilhas" (`admin.data.import` de rede, sensível; também
   `patients.write` na unidade ativa, como a importação de pacientes):
   - **`GET /patients/mother-links/preview`** → `MotherLinkPreview`: **só contagens, nenhum nome** (os menores ativos
     sem responsável legal, os sem nome da mãe e um número para cada resultado acima). Nada é gravado.
   - **`POST /patients/mother-links`** (`Idempotency-Key` obrigatório) com `{ expectedLinkable }`, o número da prévia
     que a pessoa viu. Se o número de agora for outro, `patient.mother_links_changed` (409) e nada é ligado: a tela
     mostra a prévia nova.
   - Liga até `MOTHER_LINKS_PER_REQUEST` (1.000) menores por chamada, em lotes de 50 por transação. Em cada lote, trava
     o menor e a mãe (ordem fixa por id, como 2.4.4) e **confere tudo de novo**. O que deixou de servir entre a prévia
     e a gravação é pulado (`skipped`), sem erro.
   - O vínculo: parentesco **mãe**, **responsável legal e financeira**. A auditoria é a de sempre
     (`patient.guardian_linked`, um registro por vínculo, com `source: 'mother_name'`), mais um resumo
     (`patient.mother_links_applied`, com as contagens, sem nomes).
   - Resposta `MotherLinkResult`: `linked`, `skipped` e a prévia de depois (para a tela mostrar o que sobrou).
3. **A sugestão no balcão:** o cadastro (`Patient`) ganha `motherSuggestion`. Ele vem nulo quando a regra não se
   aplica (adulto, inativo, já com responsável legal efetivo ou sem nome da mãe). Senão, traz o resultado e, em
   `linkable` e `mother_missing_birth_date`, o cadastro da mãe (`PatientRef`).
   - `linkable`: "Ligar como mãe e responsável legal", pela rota de sempre (`POST /patients/:id/guardians`, com
     `patients.write`).
   - `mother_missing_birth_date`: abrir o cadastro da mãe para completar a data de nascimento.
   - `mother_not_found`: "Cadastrar a mãe", com o formulário do responsável já com o nome da mãe.
   - `ambiguous` e `not_eligible`: a busca de responsável de sempre, para a pessoa escolher.
4. **Sem migração.** As colunas e os índices (`[tenant_id, name_key]`) já existem.

## Consequências

- Os menores importados cuja mãe também está cadastrada passam a ter responsável legal num clique do administrador,
  e a aplicação no menor deixa de travar por falta de vínculo.
- **Homônimos nunca são ligados automaticamente**: ficam para o balcão, que escolhe com a pessoa presente.
- O nome é comparado só depois de normalizado (sem acento, minúsculas, espaços únicos). Grafias diferentes
  ("Maria Jose" e "Maria José da Silva") não batem: viram `mother_not_found` e seguem para o balcão.
- A prévia e a resposta não trazem nome, CPF nem telefone. Só o cadastro aberto (`GET /patients/:id`, já auditado)
  mostra a mãe sugerida.
- Desfazer um vínculo errado é a ação de sempre ("Encerrar vínculo", com o motivo), auditada.
