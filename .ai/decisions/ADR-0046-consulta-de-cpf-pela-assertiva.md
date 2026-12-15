# ADR-0046 — Consulta de CPF pela Assertiva, só com o CPF

- **Situação:** aceita (14/12/2026). Substitui a parte do fornecedor e da ordem da tela do ADR-0012. Os itens 1, 2
  e 4 e a seção LGPD foram ampliados pelo ADR-0047 (15/12/2026): a consulta preenche também a mãe, os telefones e o
  endereço. Depois, pelo ADR-0048 (15/12/2026): também o sexo e o e-mail.
- **Decisões do proprietário (14/12/2026):**
  - contratou a **Assertiva** (produto **Localize**) no lugar do Serpro e já tem o Client ID e a Secret Key;
  - "Na tela, buscar só pelo CPF. O nome e a data de nascimento vêm preenchidos, e a data continua obrigatória para
    salvar.";
  - aprovou a **finalidade 1** (confirmação de identidade) e o uso de **só o nome e a data de nascimento** da
    resposta. Telefones, e-mails e endereços são descartados, sem mostrar nem guardar.

## Contexto

O ADR-0012 (21/11/2026) pôs a consulta de CPF no começo do cadastro novo de paciente, com o Serpro como fonte. O
Serpro pede o CPF **e** a data de nascimento e só responde quando os dois conferem. O adaptador `serpro` nunca foi
feito, porque não houve contrato. No ar, a consulta está `disabled`, e a tela pede o CPF e a data para buscar.

O proprietário contratou a Assertiva. A documentação pública foi lida em 14/12/2026
(`integracao.assertivasolucoes.com.br/v3/portal/autenticacao` e `/v3/portal/localize`):

- **Token:** `POST https://api.assertivasolucoes.com.br/oauth2/v3/token`, com HTTP Basic (Client ID e Secret),
  `Content-Type: application/x-www-form-urlencoded` e o corpo `grant_type=client_credentials`.
  - A resposta traz `access_token`, `token_type`, `expires_in` (o exemplo traz 60 s) e `scope`.
  - Erros documentados: 400 `unsupported_grant_type`, 401 `invalid_request` e 403 `access_denied`.
- **Consulta:** `GET https://api.assertivasolucoes.com.br/localize/v3/cpf?cpf=…&idFinalidade=1`, com
  `Authorization: Bearer`.
  - Finalidades documentadas: 1 (confirmação de identidade), 2 (ciclo de crédito) e 5 (legítimo interesse).
- **Resposta:**
  - `cabecalho`: protocolo, produto, funcionalidade e finalidade;
  - `resposta.dadosCadastrais`: `cpf`, `nome` e `dataNascimento` (dd/mm/aaaa);
  - os blocos `telefones`, `emails` e `enderecos`, e o `alerta`.
  - O nome social, a situação na Receita e o óbito não constam na documentação lida.
- **Erros documentados:** 400, 401, 403, 422 e 5xx. O 404 de CPF não encontrado não consta.
- **Custo:** não há ambiente de teste documentado. Cada consulta é tratada como cobrada.

A Assertiva aceita só o CPF. Então a data de nascimento deixa de ser condição para consultar e passa a vir da
consulta.

## Decisão

### 1. Tela (substitui o item 1 do ADR-0012)

- O botão "Buscar dados do CPF" funciona **só com o CPF válido**. A data de nascimento deixa de ser exigida para
  buscar, e a tela não a envia.
- A consulta preenche o **nome civil** e a **data de nascimento**. A pessoa confere e pode corrigir os dois.
- Se a pessoa já digitou um nome ou uma data diferente da consulta, a tela mostra os dois valores e deixa a pessoa
  escolher. Nada é trocado sem a escolha dela.
- As regras para salvar não mudam: a data de nascimento continua obrigatória onde já era.
- Estrangeiro sem CPF e menor "Ainda sem CPF" continuam sem consulta. O nome da mãe e o resto continuam digitados.

### 2. Contrato (0.56.0)

- `PatientCpfLookupRequest`: `cpf` obrigatório e `birthDate` **opcional**.
  - A data fica aceita só para a aba que ficou aberta durante a publicação. A API não a usa nem a envia à Assertiva.
- `PatientCpfLookupResult` ganha `birthDate` (AAAA-MM-DD ou `null`), a data de nascimento encontrada.
  - `matched: false` passa a querer dizer "CPF não encontrado".
  - `situation` já era opcional (`null`) e fica `null` com a Assertiva, que não a documenta. O mesmo vale para
    `socialName`.
- `CpfLookupSource` ganha `assertiva`.

### 3. Operadora e integração (substitui o item 3 do ADR-0012)

`CPF_LOOKUP_PROVIDER`:
- `assertiva`: a Assertiva Localize v3. Exige `ASSERTIVA_CLIENT_ID` e `ASSERTIVA_CLIENT_SECRET`. Sem as duas, a API
  se recusa a subir.
- `simulated` e `disabled` continuam como no ADR-0012 (`simulated` recusado em produção). O padrão em produção
  continua `disabled`: a Assertiva só liga quando o proprietário cola as chaves no Coolify e troca a variável.
- O `serpro` continua não implementado.

**Como a API chama a Assertiva:**
- **Finalidade 1, fixa no código.** Não há variável para trocá-la: a base legal deste ADR vale para a confirmação de
  identidade. Outra finalidade pede outro ADR e a decisão do proprietário.
- **Token:**
  - fica só na memória do processo, até 10 s antes do `expires_in` (ou até a metade, se o prazo for curto). Sem o
    `expires_in`, vale 60 s;
  - pedidos ao mesmo tempo esperam o mesmo token;
  - na resposta 401 da consulta, o token é descartado e renovado **uma vez**, e a consulta é repetida uma vez;
  - o token nunca vai para o banco, os logs ou as respostas.
- **Só o `fetch` nativo** do Node, sem pacote novo.
- **Tempo máximo de 5 s** para tudo, o token e a consulta juntos (o mesmo do ADR-0012).
- Nome genérico de cliente (`cpf-lookup/1.0`), sem a clínica, a rede nem quem consulta.
- **Sem nova tentativa** em 5xx ou tempo esgotado, porque cada consulta pode ser cobrada.

**A URL leva o CPF.** A Assertiva pede o CPF na query string, não no corpo. Por isso:
- a URL, a resposta, o token e as chaves **nunca** entram em log, mensagem de erro ou auditoria;
- os erros da integração viram `CpfLookupUnavailableError` com um motivo fixo (por exemplo "token recusado (401)"),
  sem a causa original, que pode trazer a URL;
- o log de aviso da integração (`CpfLookup`) traz só o motivo fixo e o status HTTP.
- A URL nunca sai do nosso servidor para o navegador: o navegador continua mandando o CPF no corpo do
  `POST /patients/cpf-lookup`.
- A chamada vai por HTTPS, e a query viaja cifrada. Nos servidores da Assertiva, ela fica sob o contrato de
  operadora.

### 4. Minimização e descarte

- A API lê só `resposta.dadosCadastrais.cpf`, `nome` e `dataNascimento`.
  - Telefones, e-mails, endereços, o `alerta` e o `cabecalho` são descartados na hora: o esquema de leitura não os
    copia, e eles nunca chegam ao serviço, à tela, ao banco ou aos logs.
- A resposta é tratada como dado não confiável:
  - o nome perde os caracteres de controle, junta os espaços e é cortado em 150 caracteres;
  - a data `dd/mm/aaaa` vira `AAAA-MM-DD`. Data inválida, futura ou anterior a 1900 vira `null`, e o nome continua;
  - o CPF da resposta, quando vem, tem de ser o pedido. Se for outro, a consulta é tratada como indisponível, para
    nunca preencher o cadastro com o nome de outra pessoa.
- A resposta **não é guardada** em lugar nenhum, nem em cache. Só o que a pessoa salva no cadastro fica gravado.

### 5. Resultados

| Situação na Assertiva | Resultado |
|---|---|
| 200 com `dadosCadastrais` e nome | `matched: true`, com o nome e a data (ou `null`) |
| 200 sem `dadosCadastrais` ou sem nome | `matched: false` (não encontrado) |
| 404 | `matched: false` (não encontrado) |
| 401 depois da renovação, 400, 403, 422 ou outro 4xx | `patient.cpf_lookup_unavailable` (503) |
| 5xx, erro de rede, resposta fora do formato ou de outro CPF | `patient.cpf_lookup_unavailable` (503) |
| tempo esgotado (5 s) | `patient.cpf_lookup_unavailable` (503) |
| token recusado (400, 401, 403) | `patient.cpf_lookup_unavailable` (503) |

A indisponibilidade não bloqueia o cadastro: a tela avisa e segue com o preenchimento à mão.

### 6. Limite de uso e auditoria (como no ADR-0012)

- O contador `cpf_lookup` continua: **20 consultas por hora e 100 por dia, por pessoa**. O limite é conferido antes
  de chamar a Assertiva. Ao bater o limite, `patient.usage_limit_reached` (429), também auditado.
- Cada consulta entra na auditoria como `patient.searched`, com `kind: "cpf_lookup"`, o resultado (`matched`,
  `not_matched` ou `unavailable`) e a fonte (`assertiva`).
- **Nunca** o CPF, a data de nascimento, o nome, o protocolo da Assertiva ou o token.
- A contagem das consultas por dia com `source: "assertiva"` serve para conferir a fatura da Assertiva.

### 7. Consulta simulada (`simulated`, atualizada)

Só com o CPF, sem rede e com dados fictícios:

| CPF válido que… | Resultado |
|---|---|
| começa com `999` | `patient.cpf_lookup_unavailable` (fornecedor fora do ar) |
| começa com `000` | `matched: false` (CPF não encontrado) |
| qualquer outro | `matched: true`, com um nome e uma data de nascimento fictícios, fixos para o mesmo CPF |

A data fictícia fica entre 1950 e 2009, com o dia de 1 a 28. A resposta traz `source: "simulated"`, e a tela avisa
que a consulta é simulada. A regra antiga do nascimento em 1º de janeiro saiu, porque a data não é mais enviada.

## LGPD

- **Finalidade:** confirmar a identidade de quem recebe a vacina e evitar cadastro com erro ou fraude (finalidade 1
  da Assertiva).
- **Bases legais:** as do ADR-0012. Procedimentos ligados ao atendimento (art. 7º, V) e prevenção à fraude e
  segurança do titular em processos de identificação (art. 11, II, "g").
- **Operadora:** a Assertiva Soluções, no lugar do Serpro.
- **Minimização:**
  - sai do servidor só o CPF;
  - da resposta, só o nome e a data de nascimento são usados;
  - nada da resposta é guardado.
- **Pendências do proprietário antes de ligar em produção:**
  1. **Contrato com a Assertiva como operadora:** guardar o contrato e conferir as cláusulas de operadora (tratar
     só pelas instruções da clínica, sigilo, segurança, aviso de incidente e descarte ao fim do contrato);
  2. **Política de privacidade:** avisar o titular de que o CPF é consultado na Assertiva para confirmar a
     identidade no cadastro;
  3. **Inventário de dados (registro das operações de tratamento):** registrar o tratamento, com a operadora, a
     finalidade 1, os dados enviados (CPF) e os dados usados (nome e data de nascimento).

## Consequências

- O cadastro fica mais rápido. A pessoa digita só o CPF, e o nome e a data seguem a grafia da consulta, que ela
  confere.
- Sem o nome social e a situação do CPF: a tela deixa de mostrar a situação, e o nome social continua digitado.
- Custo por consulta, controlado pelo limite de uso e conferível pela auditoria.
- **Na publicação** (sessão principal, com o OK do proprietário):
  - o proprietário cola no Coolify `ASSERTIVA_CLIENT_ID` e `ASSERTIVA_CLIENT_SECRET` e troca
    `CPF_LOOKUP_PROVIDER` para `assertiva`;
  - o primeiro teste real é com o CPF do próprio proprietário.
- **A conferir no primeiro teste real** (a documentação lida não diz):
  - o formato do CPF em `dadosCadastrais.cpf`. A API compara só os dígitos;
  - o que a Assertiva devolve para um CPF não encontrado (200 vazio, 404 ou 422). Hoje o 422 vira indisponível;
  - o `expires_in` real do token.
