# ADR-0039 — Consulta do CEP no cadastro de endereço

- **Situação:** aceita (04/12/2026).
- **Pedido do proprietário (04/12/2026):** "referente ao cadastro de enderecos inicie com o cep onde ao digitar
  aparece o endereco do cep", com a API do Serpro (Conecta gov.br, `api-cep/v1/consulta/cep/`) e os parâmetros dela.
- **Provedor** (resposta de 04/12): **"BrasilAPI agora"**.
- **Onde** (resposta de 04/12): **"os dois"**:
  - Paciente: CEP, rua, número, complemento, bairro, cidade e UF.
  - Unidade: CEP, rua, número, complemento e bairro (o cadastro da unidade também tem cidade e UF, obrigatórias).

## Contexto

O endereço do paciente e o da unidade são digitados à mão. O CEP já é validado (8 dígitos) e gravado como dígitos
(`CepSchema`/`CepValueSchema`), mas não preenche nada.

A API do Serpro pedida pelo proprietário exige adesão ao Conecta gov.br e credenciais do órgão. Daqui ela não
respondeu (tempo esgotado na conexão, 04/12). Por isso o proprietário escolheu a BrasilAPI agora, deixando o Serpro
para quando houver credenciais.

A BrasilAPI (gratuita, sem chave) já é usada na consulta do CNPJ (ADR-0022). Conferido em 04/12: no CEP ela responde
404 também quando os serviços que consulta falham ("Todos os serviços de CEP retornaram erro" para 01001-000, que
existe). Um 404 dela não prova que o CEP não existe.

## Decisão

1. **Rota `POST /addresses/cep-lookup`** com `{ cep }` no corpo. Resposta `CepAddress`: `postalCode`, `street`,
   `district`, `city`, `uf` e `source` (`brasilapi`, `viacep` ou `simulated`).
   - O CEP vai no **corpo**, nunca na URL: o CEP do paciente é parte do endereço dele.
   - O que o provedor não tem vem **nulo**. O CEP geral de uma cidade (terminado em `000`, em geral) traz só a cidade
     e a UF.
   - **Nada é gravado nem auditado.** O endereço de um CEP é dado público, e o CEP sozinho não diz de quem é. O
     endereço continua sendo salvo pela rota de sempre (paciente ou unidade), que valida tudo de novo.
2. **Quem consulta:** quem cadastra endereço. Basta uma das permissões, na unidade ativa:
   - `patients.write` (o paciente: recepção, gerente, administrador);
   - `admin.units.manage` (a unidade: administrador).
   - O aplicador, o caixa, o financeiro e o auditor não consultam (403).
3. **Provedores** (`CEP_LOOKUP_PROVIDER`):
   - `brasilapi` (padrão em produção): BrasilAPI `/api/cep/v1/{cep}`, com o **ViaCEP** de reserva (também gratuito e
     sem chave). Sem endereço da BrasilAPI (404, erro, resposta estranha ou tempo esgotado), consulta o ViaCEP.
     - Só o "não existe" explícito do ViaCEP (`{"erro": true}`) vira `address.cep_not_found` (422).
     - Os dois sem resposta útil viram `address.cep_lookup_unavailable` (503).
     - 5 segundos por chamada; nome genérico de cliente (`cep-lookup/1.0`), sem a clínica, a rede nem quem consulta.
     - Só os 8 dígitos do CEP saem do servidor.
   - `simulated` (padrão fora de produção; recusado em produção): sem rede. `00…` não existe, `99…` está fora do ar,
     o terminado em `000` é o CEP geral de Maceió/AL e o resto é "Rua Simulada NNN", "Bairro Simulado", Maceió/AL.
   - `disabled`: a consulta responde 503 e a tela deixa preencher à mão.
4. **A resposta do provedor é tratada como dado não confiável.**
   - Esquema Zod só com os campos usados.
   - Sem caracteres de controle, espaços juntados.
   - Cortado no tamanho do campo do cadastro: logradouro 150, bairro e cidade 80.
   - A UF tem de ser uma das 27; se não for, vem nula.
   - O CEP da resposta tem de ser o pedido, e a resposta precisa da cidade ou da UF. Senão, é resposta inesperada.
5. **Cache e limite em memória, sem migração.**
   - **Cache:** o CEP encontrado fica 7 dias; o inexistente, 1 hora; no máximo 5.000 CEPs (sai o mais antigo). O
     cache vale para todas as redes, porque guarda só o endereço público do CEP, nunca quem consultou. A falha do
     provedor não fica guardada.
   - **Limite:** `CEP_LOOKUPS_PER_HOUR` = 120 consultas **ao provedor** por pessoa, por hora (janela deslizante). O
     CEP vindo do cache não conta. Acima disso, `address.cep_lookup_limit_reached` (429, com `retryAfterSeconds`).
   - O limite protege os provedores gratuitos e não é controle de segurança. Por isso pode ficar em memória:
     reinicia com a API, e cada instância conta o seu. O contador de uso do banco (`usage_counters`) exigiria uma
     migração para o novo `bucket`.
6. **As telas** (T-0067, Codex):
   - O CEP vem **primeiro** no bloco de endereço.
   - Com os 8 dígitos, a tela consulta e preenche o logradouro, o bairro, a cidade e a UF.
   - O que a pessoa já digitou não é apagado. O que a consulta anterior preencheu pode ser trocado pela nova.
   - O foco vai para o Número.
   - CEP não encontrado, consulta fora do ar e limite: a mensagem do catálogo, e todos os campos continuam editáveis.

## Consequências

- O cadastro do paciente e o da unidade pedem menos digitação, e o endereço vem escrito como nos Correios.
- A consulta depende de serviços gratuitos de terceiros. Fora do ar, o cadastro segue à mão (503 com a mensagem).
- **Serpro (Conecta gov.br):** fica para quando houver adesão e credenciais. Entra como um terceiro provedor
  (`serpro`), com as credenciais só no `.env` do servidor, sem mudar o contrato. O `source` ganha o valor novo.
- Nenhuma migração: publica-se sem o backup prévio do protocolo de migrações.
- **Testes sem rede:** os testes da API usam o provedor simulado; o E2E de ponta a ponta no build de produção (CI)
  roda a API com `CEP_LOOKUP_PROVIDER=disabled` (`scripts/e2e-fullstack.sh`), e o teste confere o aviso e o endereço
  digitado à mão. Nenhum teste chama a BrasilAPI ou o ViaCEP.
