# ADR-0012 — Consulta de CPF no cadastro de paciente (Serpro)

- **Situação:** aceita (21/11/2026). **Substituído em parte pelo ADR-0046 (14/12/2026):** o fornecedor passou a ser a
  Assertiva (Localize, finalidade 1), e a tela consulta só com o CPF, que preenche o nome e a data de nascimento. Valem
  do ADR-0046 a ordem da tela (item 1), o fornecedor (item 3), a consulta simulada e a parte do operador na LGPD. Daqui
  continuam valendo a rota, a permissão, o limite de uso, a auditoria, as falhas e as bases legais.
- **Decisão do proprietário:**
  - "o CPF vem primeiro, tendo em vista que os campos serão atualizados automaticamente";
  - fonte "Serpro (oficial)", escolhida entre o Serpro e um birô comercial.

## Contexto

No cadastro novo de paciente, a pessoa que atende digita o CPF primeiro, e os outros campos se preenchem sozinhos.

**Fontes comparadas:**
- **Consulta CPF v3 do Serpro**, a fonte oficial da Receita Federal (lançada em 2026):
  - pede o CPF **e a data de nascimento** e só responde quando os dois conferem;
  - devolve o nome, o nome social (quando existe), a situação cadastral e a data de inscrição;
  - não devolve o nome da mãe;
  - não tem ambiente de teste: toda chamada conta como uso de produção, paga por consulta.
- **Birôs comerciais:** aceitam só o CPF e devolvem também o nome da mãe e contatos. Os dados vêm de bases montadas pelo fornecedor, mais caras e difíceis de justificar na LGPD.

## Decisão

1. **Ordem da tela:** o CPF e a data de nascimento vêm primeiro no cadastro novo. Com os dois válidos, a tela consulta e preenche o nome e o nome social. A pessoa confere e pode corrigir.
   - O nome da mãe e o resto continuam digitados.
   - Estrangeiro sem CPF não consulta.
2. **Rota da API:** `POST /api/v1/patients/cpf-lookup`, com `PatientCpfLookupRequest` (CPF e data de nascimento) e resposta `PatientCpfLookupResult`.
   - O CPF vai no corpo, nunca na URL.
   - Exige `patients.write`.
   - O navegador nunca fala com o Serpro.
3. **Fornecedor** (`CPF_LOOKUP_PROVIDER`):
   - `simulated`, o padrão fora de produção: dados fictícios e determinísticos para desenvolver e testar sem custo (regras abaixo);
   - `disabled`, o padrão em produção até haver contrato: a rota responde `patient.cpf_lookup_unavailable` (503), e a tela segue com o preenchimento à mão;
   - `serpro`, ainda não implementado. O adaptador sai depois da contratação, com o Manual de Informações Técnicas da v3 e as credenciais (chave e segredo do consumidor) só no `.env`.
   - `simulated` em produção é recusado na subida da API.
4. **Limite de uso:** cada consulta real é paga. Há um contador próprio (`cpf_lookup`) de 20 consultas por hora e 100 por dia, por pessoa. Ao bater o limite, a rota responde `patient.usage_limit_reached` e registra na auditoria, como as buscas.
5. **Auditoria e privacidade:**
   - Cada consulta entra na auditoria como `patient.searched`, com `kind: "cpf_lookup"`, o resultado (`matched`, `not_matched` ou `unavailable`) e a fonte.
   - Nunca o CPF, a data de nascimento ou o nome.
   - A resposta do fornecedor não é guardada: só o que a pessoa salva no cadastro.
   - O logger já não registra corpos de requisição.
6. **Falhas:**
   - tempo máximo de 5 s por consulta;
   - erro ou tempo esgotado no fornecedor dá `patient.cpf_lookup_unavailable` e não bloqueia o cadastro;
   - a consulta acontece fora da transação do banco.

### Consulta simulada (`simulated`)

Para quem testa, sem custo e com dados fictícios:

| CPF válido e… | Resultado |
|---|---|
| data de nascimento em 1º de janeiro | `matched: false` (CPF e nascimento não conferem) |
| CPF que começa com `999` | `patient.cpf_lookup_unavailable` (fornecedor fora do ar) |
| CPF que começa com `000` | `matched: true`, situação "Suspensa" |
| qualquer outro | `matched: true`, situação "Regular" e um nome fictício fixo para o mesmo CPF |

A resposta traz `source: "simulated"`, e a tela avisa que a consulta é simulada.

## LGPD

- **Finalidade:** identificar corretamente quem recebe a vacina e evitar cadastro com erro ou fraude.
- **Bases legais:** procedimentos ligados ao atendimento (art. 7º, V) e prevenção à fraude e segurança do titular em processos de identificação (art. 11, II, "g").
- **Minimização:** a consulta só pede o CPF e o nascimento e só usa o nome, o nome social e a situação.
- **Operador:** o Serpro.
- **Pendências do proprietário antes da produção:**
  - avisar o titular na política de privacidade;
  - registrar o tratamento no inventário;
  - guardar o contrato do Serpro como contrato de operador.

## Consequências

- O cadastro fica mais rápido, e o nome segue a grafia oficial. O nome da mãe continua manual.
- Custo por consulta, pós-pago, que o limite de uso ajuda a controlar.
- **Próximos passos:**
  - telas (tarefa do Codex);
  - contratação pelo proprietário na Loja Serpro, com o CNPJ;
  - adaptador `serpro`, com teste em produção controlado.
