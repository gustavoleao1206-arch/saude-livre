# ADR-0048 — A consulta de CPF preenche também o sexo e o e-mail

- **Situação:** aceita (15/12/2026). Amplia o ADR-0047: o sexo e o e-mail saem da lista do que é descartado. O resto do
  ADR-0046 e do ADR-0047 continua valendo: Assertiva Localize v3, finalidade 1, só o CPF sai do servidor, limite de uso,
  auditoria sem dados pessoais e nada guardado da resposta.
- **Pedido do proprietário (15/12/2026):** "Falta incluir o sexo e o e-mail atualizado".

## Contexto

A mesma resposta da finalidade 1 (referência da Localize lida em 15/12/2026) já traz:
- `resposta.dadosCadastrais.sexo`, por extenso no exemplo da documentação (`"Masculino"`);
- `resposta.emails[]`, cada item só com `email`. **Nenhum e-mail traz data**, e a documentação não diz a ordem da
  lista, como nos endereços (ADR-0047);
- `resposta.emailsAdicionados[]`: e-mails que os usuários da nossa conta cadastraram na Assertiva. Não são da base dela.

Não há consulta nova nem custo a mais.

## Decisão

### 1. O que a API lê da resposta

| Campo | Origem na Assertiva | Regra |
|---|---|---|
| Sexo | `dadosCadastrais.sexo` | `Masculino` ou `M` → `male`; `Feminino` ou `F` → `female`, sem diferença de maiúsculas, acentos e espaços nas pontas. Outro valor, ou nenhum, → `null` |
| E-mail | `emails[]` | o **primeiro válido da lista**, pela mesma regra do e-mail do cadastro (`EmailSchema`: sem espaços nas pontas, em minúsculas, até 254 caracteres). Item inválido ou fora do formato é pulado |

- **E-mail atualizado:** a Assertiva não informa a data dos e-mails. A API usa o primeiro válido da lista, que é o que
  ela põe em primeiro. **A conferir no primeiro teste real:** se o primeiro e-mail é o atual.
- `emailsAdicionados` continua descartado.
- A consulta nunca devolve "Não informado": essa opção é escolha de quem cadastra.

### 2. Contrato (0.59.0)

`PatientCpfLookupResult` ganha dois campos, sempre presentes: `sex` (`female`, `male` ou `null`) e `email` (texto ou
`null`). Com `matched: false`, os dois vêm `null`.

### 3. Tela (T-0089, Codex)

As regras do ADR-0047 valem para os dois campos novos:
- campo vazio é preenchido;
- igual fica como foi digitado (no e-mail, sem diferença de maiúsculas e espaços);
- diferente vai para a escolha "Usar os dados da consulta?". O sexo "Não informado" já escolhido também entra na
  escolha.

Além disso:
- **O sexo vale para todas as idades.** É dado cadastral, como o nome e a data.
- **Menor de idade não recebe o e-mail**, como já não recebe os telefones. Os contatos do menor são os dos
  responsáveis.
- O aviso de conferência passa a citar o e-mail: telefone, e-mail e endereço de base de dados podem estar
  desatualizados.

### 4. Consulta simulada (`simulated`, atualizada)

- **Sexo:** o do primeiro nome fictício. A lista alterna feminino e masculino: Ana, Bruno, Carla, Daniel, Elisa, Fábio,
  Gabriela, Heitor.
- **E-mail:** `pessoa.XXXX@exemplo.test`, em que `XXXX` são os 4 últimos dígitos do CPF. O domínio `.test` é
  reservado e não entrega mensagens.
- **CPF que começa com `001`:** vem sem o e-mail, como sem os outros contatos. O sexo continua.

## LGPD

- **Finalidade:** continua a **1** (confirmação de identidade). O e-mail é contato, como o telefone. Vale para ele a
  mesma confirmação pendente do ADR-0047 (item 4 abaixo).
- **Minimização:**
  - da resposta, passam a ser usados também o sexo e **um** e-mail;
  - continuam descartados o RG, a situação cadastral, o óbito provável, o CPF e a data de nascimento da mãe, os blocos
    "adicionados", a renda, as empresas e o resto;
  - nada da resposta é guardado: só o que a pessoa salva no cadastro;
  - a auditoria continua sem dados pessoais.
- **Crianças e adolescentes (art. 14):** o e-mail do menor não é preenchido.
- **Pendências do proprietário.** A consulta está ligada no ar desde 14/12/2026; as pendências do ADR-0047 continuam,
  e os itens 2 e 3 passam a citar também o sexo e o e-mail:
  1. contrato com a Assertiva como operadora;
  2. política de privacidade;
  3. inventário de dados;
  4. confirmar com quem cuida da LGPD que a finalidade 1 cobre o preenchimento dos contatos.

## Consequências

- Com o CPF, o cadastro novo vem com o nome, a data, o sexo, a mãe, os telefones, o e-mail e o endereço. A pessoa
  confere e corrige.
- **A conferir no primeiro teste real** (somam-se aos do ADR-0047):
  - o formato do `sexo` (por extenso, como na documentação, ou abreviado);
  - se o primeiro e-mail da lista é o atual.
