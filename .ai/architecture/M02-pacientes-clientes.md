# Módulo 02 — Pacientes e clientes

> **Fases A (análise), B (arquitetura) e C (contratos) — APROVADAS pelo proprietário em 12/11/2026**, com as 9 decisões da seção 5. Dois ajustes em relação à proposta:
> - **CPF obrigatório para todos**, inclusive menores (decisão 4). O menor sem o número em mãos só é cadastrado marcando "ainda sem CPF", e o cadastro fica com pendência.
> - **As unidades são dos mesmos donos, mas com CNPJs diferentes** (decisão 9). Cada CNPJ é controlador, e o cadastro único é uso compartilhado entre controladores do mesmo grupo (2.5).
>
> **Homologado pelo proprietário em 12/11/2026.** Execução: C-05, C-06, T-0005, T-0006, C-07, a revisão independente final (S1–S10, F1–F15) e a T-0007, todas em 12/11/2026 (seção 6).
>
> Revisada em 12/11/2026 depois de uma **revisão independente adversarial**. Os 22 achados foram incorporados:
> - máscara do CPF reduzida, porque junto com a busca revelava o número;
> - idempotência sem dados pessoais guardados;
> - `sl_readonly` fora das tabelas novas;
> - migração das permissões viável com RLS;
> - limites persistentes contra cópia em massa;
> - todas as formas de deixar um menor sem responsável cobertas;
> - consentimento por canal;
> - unificação simples de duplicados;
> - auditoria sem nome do paciente;
> - campos exigidos conforme o papel da pessoa.
>
> Autor: Claude · 12/11/2026 · início autorizado pelo proprietário em 12/11/2026, logo após a homologação do M01.

## 1. Objetivo

Criar o **cadastro único de pessoas da rede**, a base que os próximos módulos usam:
- **quem é atendido** (paciente) e **quem responde por ele** (responsável legal de menor ou de pessoa sob curatela, e quem paga);
- **um cadastro só por pessoa**, encontrado em qualquer unidade da rede, com deduplicação por CPF e aviso de provável duplicidade;
- **o que a pessoa autorizou** (consentimentos de comunicação, com histórico), conforme a LGPD;
- **proteção dos dados pessoais**: identificadores cifrados, mascaramento, limites contra cópia em massa e registro de quem consultou.

Agendamentos (M07), vendas (M05), aplicações (M08), pacotes (M09) e o CRM (M11) passam a apontar para este cadastro.

## 2. Fase A — Análise

### 2.1 Dentro do escopo

| # | Capacidade | Detalhe |
|---|---|---|
| 1 | Cadastro de pessoas físicas | Nome civil, **nome social**, data de nascimento, sexo, nome da mãe, CPF, CNS (Cartão Nacional de Saúde), documento estrangeiro, telefones, e-mail, endereço e observações administrativas. A mesma pessoa pode ser **paciente**, **responsável** e **pagador** (a mãe que se vacina e traz o filho); os campos exigidos dependem do papel (2.4.2). |
| 2 | Busca | Por nome ou nome social (sem diferenciar acentos e maiúsculas), CPF, CNS ou documento estrangeiro completos, ou telefone, com filtro por data de nascimento. Também na busca global (Ctrl/⌘+K). |
| 3 | Deduplicação | CPF, CNS e documento estrangeiro únicos na rede (bloqueio). Sem eles, aviso de **provável duplicidade**, que exige confirmação explícita para cadastrar mesmo assim. |
| 4 | Unificação simples | "Marcar como duplicado": numa operação só, leva identificadores, responsáveis, dependentes e o estado dos consentimentos para o cadastro correto e inativa o duplicado. Os módulos seguintes acrescentam as referências deles (vendas, aplicações…). |
| 5 | Responsáveis | Vínculo entre pessoas: responsável **legal** (mãe, pai, tutor, guardião judicial, curador) e/ou **financeiro** (quem paga). Menor de 18 anos precisa de pelo menos um responsável legal (decisão 3). Histórico dos vínculos encerrados. |
| 6 | Consentimentos | Autorização e revogação **por finalidade e canal** (lembretes de vacinação; ofertas e promoções × WhatsApp, SMS, e-mail, ligação), com quem autorizou (o titular ou o responsável legal), como, quando, quem registrou e **qual versão do termo**. Histórico imutável e uma regra única de "pode contatar?". |
| 7 | Termos de consentimento | Texto de cada finalidade com versão e situação (rascunho ou publicado), publicado pelo administrador em Configurações. |
| 8 | Inativação | Sem exclusão: inativar com motivo (duplicado, óbito, a pedido do titular, outro) e reativar. **Nenhum inativo recebe comunicação.** |
| 9 | Proteção e rastreabilidade | Identificadores **cifrados**; máscara curta (`•••.•••.•••-34`); "mostrar completo" com permissão própria e auditoria; limites por usuário gravados no banco; auditoria das buscas (tipo e quantidade, nunca o termo) e de quem abriu cada cadastro; histórico de alterações (quais campos, sem os valores). |
| 10 | Base técnica | RLS, FKs compostas, livros-razão com dupla barreira, trava otimista, `Idempotency-Key` sem dado pessoal guardado, novos códigos de erro e de auditoria, extensão da **suíte de isolamento**, permissões novas nos papéis do sistema, opção de **MFA para todos** (decisão 8). |

### 2.2 Fora do escopo

- **Qualquer dado clínico**: alergias, anamnese, histórico de vacinas, contraindicações e termo de consentimento do procedimento ficam no M08, com permissões clínicas próprias. O campo de observações é só administrativo, e a tela avisa para não registrar informação de saúde.
- **Empresas (pessoa jurídica) como clientes**, como vacinação in company. A rede atende empresas; elas entram com vendas (M05), junto com contrato, preço e faturamento (decisão 2). Os funcionários vacinados já entram no cadastro de pessoas do M02.
- **Envio de mensagens:** o M02 só **registra** o que foi autorizado e responde "pode contatar?". O envio é do M07 (lembretes) e do M11 (CRM).
  - **Comunicações do serviço** (confirmação e remarcação de agendamento) não dependem de consentimento; o M07 as define, com direito de oposição.
- **Unificação completa** (com vendas, aplicações e pacotes): cada módulo estende a operação de 2.1.4; a versão final sai antes da migração do SuaERPWeb (`ROADMAP.md`).
- Importação do SuaERPWeb (marco ★), que terá regras próprias para dados incompletos (2.4.2).
- Busca de endereço pelo CEP em serviço externo e código IBGE do município (fiscal, M13, ou RNDS).
- **Direitos do titular e retenção:** exportação dos dados do titular, anonimização e política de retenção (LGPD art. 18) dependem da assessoria jurídica e do encarregado (DPO) e ficam para antes da produção. O M02 já atende correção (editar) e oposição (revogar), e o desenho não grava nome do paciente na auditoria imutável (2.4.11), para não travar a anonimização futura.
- RNDS/SI-PNI e CADSUS. Raça/cor, nacionalidade e município de residência **não** são coletados no M02: são dados sensíveis ou desnecessários agora. Entram se a RNDS os exigir, o que será confirmado no módulo da RNDS.
- Listas e relatórios de pacientes (M12).
- Emancipação de menores (rara no atendimento). Por ora, o menor emancipado segue a regra geral.

### 2.3 Quem faz o quê (permissões)

Permissões novas no catálogo (nenhuma é sensível nem só de rede):

| Código | O que permite |
|---|---|
| `patients.read` *(já existe)* | Buscar pessoas e abrir o cadastro (identificadores mascarados), ver responsáveis, dependentes, consentimentos e termos. |
| `patients.write` *(nova)* | Cadastrar e editar pessoas, vincular e encerrar responsáveis, registrar consentimentos, inativar (inclusive como duplicado) e reativar. |
| `patients.identifiers.reveal` *(nova)* | Mostrar o CPF, o CNS e o documento estrangeiro completos (auditado e limitado). |

Os termos de consentimento são publicados com a permissão existente `admin.settings.manage` (de rede).

Papéis do sistema (a regra de cada papel decide os códigos novos):

| Papel | `patients.read` | `patients.write` | `patients.identifiers.reveal` |
|---|---|---|---|
| Administrador da rede | ✅ | ✅ | ✅ |
| Gerente de unidade | ✅ | ✅ (decisão 5) | ✅ (decisão 5) |
| Recepção | ✅ | ✅ | ✅ |
| Auditor | ✅ | — | — |
| Financeiro, Caixa, Aplicador | — | — | — (recebem a consulta com vendas, M05, e aplicações, M08) |

**Por que o Gerente precisa de `patients.write`:** pela regra de contenção do M01 (seção 3.6), quem gerencia usuários só concede papéis e só gere pessoas cujas permissões ele também tem. Se a Recepção tiver `patients.write` e o Gerente não, o Gerente deixa de criar recepcionistas, gerar senha provisória para elas ou redefinir o MFA delas.

**O cadastro é da rede, a permissão é da unidade ativa:** quem tem `patients.read` na unidade em que está trabalhando encontra qualquer pessoa da rede (o paciente cadastrado em A é atendido em B). A unidade de cadastro fica registrada só como informação.

### 2.4 Regras de negócio

1. **Uma pessoa, um cadastro na rede.** CPF, CNS e documento estrangeiro (tipo + país + número), quando informados, são **únicos na rede**, contando também os inativos (`patient.cpf_duplicate`, `patient.cns_duplicate`, `patient.foreign_document_duplicate`). A resposta traz o id do cadastro existente para a tela abrir. O caminho de saída para dois cadastros da mesma pessoa é "marcar como duplicado" (item 7).

2. **Campos e papéis.**
   - **Papéis:**
     - **paciente**: quem é atendido (marcado no cadastro);
     - **responsável legal**: tem vínculo legal ativo com um menor ou com um adulto curatelado;
     - **pagador**: só vínculo financeiro.
   - **Quando as exigências valem:** **ao cadastrar** e **quando o campo é alterado**. O que falta num cadastro antigo vira **pendência** visível na tela (por exemplo, "maior de idade sem CPF"), sem bloquear outras alterações. Assim, o menor marcado "ainda sem CPF" que faz 18 anos continua editável. O banco guarda só as restrições que nunca podem ser violadas (nome, unicidade e coerência), o que deixa espaço para a importação do ERP (★) entrar com pendências.

   | Campo | Regra | Exigido de |
   |---|---|---|
   | Nome civil | 2 a 150 caracteres; espaços normalizados; letras (com acento), espaço, apóstrofo, hífen e ponto | todos |
   | Nome social | opcional; quando houver, é o nome **exibido** em todas as telas; o nome civil só aparece no cadastro e onde a lei exige (recibo, nota fiscal) | — |
   | Data de nascimento | não pode ser futura nem anterior a 1900 | paciente; responsável legal |
   | Sexo | feminino, masculino ou não informado (vale para calendários vacinais e para a RNDS) | paciente |
   | Nome da mãe | recomendado (identifica a pessoa na deduplicação e na RNDS); opção "mãe não declarada" | — |
   | CPF | dígitos verificadores válidos, sem sequências repetidas (`111.111.111-11`) | **todos** (decisão 4), exceto estrangeiro com documento. **Menor** sem o número em mãos: marcar "ainda sem CPF", o que gera a pendência "menor sem CPF" até o número ser informado; a marcação não vale para maior de idade |
   | CNS | 15 dígitos com a validação oficial (iniciados em 1 ou 2 — definitivo — ou em 7, 8 e 9 — provisório) | — |
   | Documento estrangeiro | tipo (passaporte, RNM/CRNM, outro), número e país | quem não tem CPF |
   | Telefones | até dois, com DDD (ou internacional com `+`), marcando qual tem WhatsApp | todo maior de idade (decisão 4); o menor usa o do responsável |
   | E-mail | opcional | — |
   | Endereço | opcional no M02 (CEP, logradouro, número, complemento, bairro, cidade, UF) | — |
   | Observações | até 500 caracteres, **administrativas**; a tela avisa: "não registre informações de saúde aqui" | — |

   - **Pagador só financeiro:** segue a mesma regra de CPF e telefone (decisão 4). O M13 vai definir o que mais a nota fiscal exige (endereço).

3. **Provável duplicidade** (pessoa sem identificador, ou com identificadores diferentes):
   - **critérios:**
     - mesmo nome normalizado (sem acento, maiúsculas e espaços extras) **e** mesma data de nascimento; ou
     - mesma data de nascimento **e** mesmo nome da mãe **e** nome parecido (gêmeos com nomes parecidos caem aqui e só pedem confirmação);
   - a tela consulta antes de salvar (`POST /patients/duplicate-check`) e mostra os candidatos só com o **nome exibido**, a data de nascimento, a máscara curta e a unidade de cadastro;
   - a API repete a verificação no `POST /patients`. Para cada pessoa nova do corpo (inclusive um responsável cadastrado junto), havendo candidato não confirmado em `acknowledgedDuplicateIds`, responde `patient.possible_duplicate` com os candidatos. Cadastrar mesmo assim fica auditado.

4. **Menores e responsáveis:**
   - **Menor:** menos de 18 anos na data de hoje, no fuso da unidade ativa.
   - **Responsável legal só nestes casos:**

     | Parentesco | Quando pode ser legal |
     |---|---|
     | mãe, pai | de menor |
     | tutor, guardião judicial (guarda) | só de menor |
     | curador | só de adulto curatelado |
     | avó/avô, irmão/irmã, outro | nunca: só como responsável **financeiro** (a avó que traz a criança não autoriza consentimentos por ela) |

   - Um vínculo pode ser legal, financeiro ou os dois. Só financeiro vale para qualquer idade (o filho que paga a vacina da mãe idosa).
   - **Menor precisa de pelo menos um responsável legal ativo** (`patient.guardian_required`), informado no próprio cadastro: pessoa já cadastrada ou cadastrada junto, na mesma transação.
   - **O que não pode deixar um menor sem responsável legal** (`patient.last_legal_guardian`):
     - encerrar o vínculo;
     - desmarcar o "legal";
     - inativar o responsável (como duplicado, a pedido ou outro motivo);
     - mudar a data de nascimento de alguém sem responsável de forma que vire menor. Nesse caso, a mesma alteração precisa trazer o responsável.
   - **Exceção: óbito do responsável.** É permitido registrar, e os dependentes menores ganham a pendência "sem responsável legal" até um novo vínculo.
   - **Concorrência:** as operações que mexem em vínculos travam as linhas das **duas** pessoas, em ordem fixa (pelo id). Assim, duas recepcionistas não removem ao mesmo tempo os dois últimos responsáveis, nem criam o ciclo A responsável por B e B por A.
   - **Validade do responsável:** precisa ser uma pessoa cadastrada e ativa, diferente da própria pessoa e que não seja dependente dela.
   - **Responsável menor de 18 anos** (mãe adolescente): gera **aviso**, não bloqueio.
   - Até 4 responsáveis ativos por pessoa.
   - **Aos 18 anos**, o vínculo legal de mãe, pai, tutor ou guardião deixa de valer (sem apagar o histórico); a tela mostra "maior de idade" e o vínculo segue só como financeiro, se estiver marcado.

5. **Consentimentos** (LGPD arts. 7º, 8º e 14):
   - **Finalidades no M02:** **lembretes de vacinação** (próximas doses e campanhas) e **ofertas e promoções**.
   - **Canais:** WhatsApp, SMS, e-mail e ligação.
   - ~~**Sem registro = não autorizado** (opt-in).~~ **Mudou em 06/12/2026 (ADR-0043):** o cadastro autoriza a
     comunicação. Sem registro, a pessoa está autorizada em todos os canais; o registro vazio é o pedido para não
     receber.
   - **Cada registro traz o conjunto completo** de canais autorizados para a finalidade **depois dele**:
     - revogar só o SMS = novo registro com os canais que continuam (ex.: só WhatsApp);
     - revogar tudo = conjunto vazio.
   - **Estado atual:** é o último registro de cada finalidade.
   - **O que cada registro guarda:** finalidade, canais, versão do termo (obrigatória quando há algum canal), quem deu, forma (verbal presencial, termo assinado ou meio digital), quem registrou, unidade e horário.
   - **Quem dá:** o titular, ou um responsável legal ativo **daquela** pessoa.
   - **Menor de 18 anos:** só o responsável legal autoriza (`consent.guardian_required`). **Ao completar 18 anos**, o que o responsável autorizou deixa de valer, e a pessoa precisa autorizar por si (decisão 6).
   - **Revogar** é tão simples quanto autorizar, vale na hora (LGPD art. 8º, § 5º) e é **sempre aceito**, mesmo para pessoa inativa ou com pendências.
   - **Imutáveis:** os registros não podem ser alterados nem apagados.
   - **"Pode contatar?"** é uma função única do backend, usada por M07 e M11. Responde sim só se as quatro condições valem:
     - finalidade e canal autorizados no estado atual;
     - quem autorizou ainda é válido (maioridade e vínculo legal);
     - pessoa **ativa**;
     - contato presente.

6. **Termos de consentimento:**
   - Cada finalidade tem textos com versão e situação: **rascunho** ou **publicado**. Consentimento só aponta para versão **publicada** da mesma finalidade (a tela sugere a vigente).
   - O administrador publica uma nova versão; as anteriores ficam guardadas.
   - Uma rede nova nasce com **rascunhos**, que a assessoria jurídica revisa antes de o administrador publicar. Os dados de demonstração nascem com termos publicados.

7. **Inativação, sem exclusão:**
   - **Motivos:** duplicado, óbito (com data), a pedido do titular, outro (com descrição).
   - **"Marcar como duplicado"** aponta o cadastro correto (ativo, outra pessoa, sem cadeia de duplicados). Numa transação só:
     - leva para o cadastro correto os identificadores que ele não tem (cifrados de novo para ele);
     - leva os vínculos de responsável e de dependente ativos;
     - grava no cadastro correto, para cada finalidade, um consentimento com os canais **comuns aos dois** (nunca amplia, e uma revogação nunca se perde).
   - **Inativo:**
     - não aparece na busca padrão (há o filtro "incluir inativos");
     - não pode ser editado nem receber vínculos novos (`patient.inactive`);
     - continua aceitando **revogação** de consentimento.
   - **Reativar:** com `patients.write`. Óbito só se reverte com `patients.write` em vínculo de rede (`access.forbidden`).

8. **Exibição e mascaramento:**
   - **Máscara curta:** a máscara `***.456.789-**` revela 6 dos 9 dígitos-base; com os dígitos verificadores, sobram mil candidatos, testáveis pela própria busca. A proposta usa:
     - CPF `•••.•••.•••-34` (só os verificadores);
     - CNS `••• •••• •••• ••34`;
     - documento estrangeiro só com os 2 últimos caracteres.
   - **"Mostrar completo"** (`POST /patients/:id/reveal-identifiers`): exige `patients.identifiers.reveal`, gera o evento `patient.identifiers_revealed` e tem limite de 30 por hora e 100 por dia por usuário.
   - **Nome:** listas, busca global, candidatos de duplicidade e auditoria mostram o **nome exibido** (social, quando houver). O nome civil só aparece no cadastro.
   - Nenhum identificador completo em URL, log, cache do navegador ou armazenamento local.
   - **Busca nunca na URL:** é um `POST` com o termo no corpo (nomes, CPF e telefones aparecem em logs de proxy e no histórico do navegador quando vão na URL).

9. **Busca e limites contra cópia em massa** (decisão 7):
   - **Termo obrigatório:**
     - nome com pelo menos 3 letras; ou
     - CPF, CNS ou documento estrangeiro completos; ou
     - telefone com DDD.
   - **Sem "listar todos":** a tela inicial mostra os **últimos 20 cadastros abertos pelo próprio usuário**.
     - **Revisto em 03/12/2026 (ADR-0036):** quem tem a permissão `patients.list` (por padrão, só o Administrador da rede) vê a lista completa, em páginas, com o total e filtros por unidade, letra e situação. Cada página conta no limite de buscas e grava `patient.listed`.
   - **Até 50 resultados por busca, sem página seguinte:** "Mostrando os 50 mais parecidos; refine a busca". Paginar pelo alfabeto inteiro permitiria copiar a base.
   - **Limites por usuário, gravados no banco** (valem em todas as sessões e não zeram quando a API reinicia):

     | Ação | Limite |
     |---|---|
     | Buscas | 300 por hora |
     | Buscas por identificador sem resultado | 30 por dia (testar números) |
     | Cadastros diferentes abertos | 300 por dia |

   - **Ao bater um limite:**
     - a ação é recusada (`patient.usage_limit_reached`, com o horário de liberação);
     - fica o evento `patient.usage_limit_reached` na auditoria, com destaque na tela;
     - o administrador ajusta os limites em Configurações.
   - **Auditoria das buscas:** cada busca gera `patient.searched` com o tipo (nome, CPF, CNS, documento, telefone) e a quantidade de resultados, **nunca o termo**.

10. **Edição simultânea:** o cadastro tem `version`; quem salva uma versão antiga, inativa ou reativa com versão antiga recebe `resource.version_conflict`. Trocar um identificador exige digitar o número novo completo (o mascarado nunca volta para o formulário).

11. **Auditoria e registro de acesso:**
    - **Eventos:**
      - busca (2.4.9);
      - cadastro;
      - alteração (lista dos **campos** alterados, sem os valores);
      - abertura do cadastro (`patient.viewed`, no máximo um a cada 15 minutos por usuário e pessoa);
      - identificadores mostrados;
      - cadastro apesar de provável duplicidade;
      - inativação, marcação como duplicado e reativação;
      - vínculo, alteração e encerramento de responsável;
      - consentimento registrado;
      - termo publicado;
      - limite atingido.
    - **Sem nome do paciente na trilha imutável:** o evento guarda só o id (`entity_label` vazio). A tela de auditoria mostra o nome exibido na hora da leitura, e só para quem tem `patients.read`; os demais veem "Paciente". Assim, a futura anonimização do cadastro também anonimiza a trilha, sem mexer no gatilho que protege a auditoria.
    - **"Quem abriu este cadastro"** fica na tela de auditoria, filtrando pelo registro (filtro `entityId` existente, com o novo tipo `patient`). Serve para responder a pedidos do titular (LGPD art. 37).

### 2.5 Base legal (a validar com a assessoria jurídica)

- O cadastro para vacinar é tratamento de dado pessoal ligado à saúde. A base é a **tutela da saúde** em serviço de saúde (LGPD art. 11, II, "f"), mais o cumprimento de obrigação legal e regulatória (registro das vacinas aplicadas). **Não depende de consentimento.**
- Dados de crianças e adolescentes podem ser tratados com essas mesmas bases, desde que no seu melhor interesse (LGPD art. 14 e Enunciado CD/ANPD nº 1/2023).
- **Ofertas e promoções** exigem consentimento específico, destacado e revogável. **Lembretes de vacinação** poderiam ter outra base (continuidade do cuidado), mas a proposta os trata também como consentimento, que é o caminho mais seguro até a assessoria opinar.
- **Nome social:** respeitado em todo o atendimento (Carta dos Direitos dos Usuários da Saúde, Portaria MS nº 1.820/2009). Não é certo que o Decreto nº 8.727/2016 obrigue uma clínica privada, mas a regra é desta proposta.
- **Vários CNPJs do mesmo grupo (decisão 9):** as unidades têm os mesmos donos, mas CNPJs diferentes. O M01 já modela isso: cada unidade pertence a um CNPJ (`legal_entities`) do tenant. Para a LGPD:
  - **cada CNPJ é controlador**, e o cadastro único da rede é **uso compartilhado de dados entre controladores do mesmo grupo** (controladoria conjunta);
  - **os termos de consentimento nomeiam todos os CNPJs:** ao publicar uma versão, o sistema grava nela a lista dos CNPJs ativos do tenant (razão social e CNPJ). Se um CNPJ ativo não estiver na versão publicada (uma unidade nova, por exemplo), a tela de termos avisa que é preciso publicar uma nova versão;
  - **cada consentimento registra a unidade** e, por ela, o CNPJ que coletou;
  - o **aviso de privacidade** cita o compartilhamento entre os CNPJs do grupo, e um **acordo entre os CNPJs** define as responsabilidades de cada um. Os dois são documentos da assessoria jurídica, pendentes antes da produção;
  - **dado de saúde entre os CNPJs** (LGPD art. 11, § 4º): o compartilhamento só vale para prestar o serviço de saúde em benefício do titular, como o histórico de vacinas visto em qualquer unidade (M08). Nunca para obter vantagem econômica, como segmentar promoções pelo histórico de vacinas. A regra fica registrada para o M08 e o M11.
- Antes da produção continuam pendentes: RIPD, encarregado (DPO), textos finais dos termos, aviso de privacidade, acordo entre os CNPJs do grupo, política de retenção e fluxo dos direitos do titular (listados no `ROADMAP.md`).

## 3. Fase B — Arquitetura

### 3.1 Modelo de dados

Todas as tabelas de tenant têm `tenant_id`, `ENABLE` + `FORCE ROW LEVEL SECURITY` e FKs compostas `(tenant_id, id)`, como no M01. **Todas as tabelas novas ficam fora do `sl_readonly`** (`REVOKE ALL`). O papel de diagnóstico consegue definir `app.tenant_id` na própria conexão, e o RLS não o impediria de ler dados pessoais. Um teste fixa isso.

| Tabela | Campos principais | Observações |
|---|---|---|
| `patients` | tenant_id, id, is_patient, full_name, social_name, search_name, birth_date, sex, mother_name, mother_undeclared, cpf_ciphertext, cpf_index, cpf_pending ("ainda sem CPF", só menor), cns_ciphertext, cns_index, foreign_doc_type, foreign_doc_country, foreign_doc_ciphertext, foreign_doc_index, phone_1, phone_1_whatsapp, phone_2, phone_2_whatsapp, email (`citext`), postal_code, street, number, complement, district, city, uf, notes, registered_unit_id, status, inactivation_reason, inactivation_note, deceased_on, duplicate_of_id, inactivated_at/by, version, created_at/by, updated_at/by | únicos parciais `(tenant_id, cpf_index)`, `(tenant_id, cns_index)` e `(tenant_id, foreign_doc_index)` onde não nulos (inclui inativos); `search_name` = nome civil + nome social normalizados, com índice trigram (`pg_trgm`); índices em `birth_date` e nos telefones; checks de coerência (óbito ⇒ `deceased_on`; duplicado ⇒ `duplicate_of_id` ≠ id; `cpf_pending` ⇒ sem CPF); só `full_name` é `NOT NULL` entre os campos pessoais (2.4.2) |
| `patient_guardians` | tenant_id, id, patient_id, guardian_id, relationship, is_legal, is_financial, created_at/by, ended_at/by, end_reason | único `(tenant_id, patient_id, guardian_id)` onde `ended_at` é nulo; checks `patient_id <> guardian_id` e `is_legal OR is_financial`; `is_legal` só com os parentescos de 2.4.4; encerrar = preencher `ended_at` (nunca apagar) |
| `consent_terms` | tenant_id, id, purpose, version, status, body, controllers (`jsonb`: CNPJ e razão social dos CNPJs ativos no momento da publicação, decisão 9), published_at/by | único `(tenant_id, purpose, version)` e `(tenant_id, id, purpose)` (alvo da FK dos consentimentos); só passa de rascunho a publicado |
| `consent_events` | tenant_id, id, patient_id, purpose, channels (`text[]`, conjunto completo depois do registro), term_id, given_by (`self`/`guardian`), given_by_guardian_id, method, recorded_by, unit_id, recorded_at | **livro-razão**; FK `(tenant_id, term_id, purpose)` garante o termo da mesma finalidade |
| `patient_recent_views` | tenant_id, user_id, patient_id, viewed_at | "últimos abertos" da tela inicial (até 20 por usuário, os mais antigos são podados); não é trilha: a trilha fica em `audit_events` |
| `usage_counters` | tenant_id, user_id, bucket, window_start, count | limites de 2.4.9 e do "mostrar completo"; incremento atômico com lock de linha, no padrão de `login_attempts` |

- **Livros-razão com dupla barreira, como a auditoria do M01:** `consent_events` e `consent_terms` têm `sl_app` só com INSERT/SELECT (em `consent_terms`, UPDATE só da coluna `status`) **e** gatilho que recusa alteração e exclusão.
- **Extensão nova:** `pg_trgm` (*trusted* no PostgreSQL 18, criada pela migração como o `citext` no M01). O `search_name` é calculado na API (minúsculas, sem acento, espaços únicos), então `unaccent` não é necessária.
- **Telefones** gravados em E.164 (`+5511987654321`); a busca por telefone compara os dígitos.
- **Ids gerados na API** (UUIDv7) antes de cifrar, porque o id entra nos dados associados da cifragem (3.2).
- Nenhuma coluna de dado clínico em tabela do M02.

### 3.2 Identificadores cifrados e índice cego (ADR-0009, aceito)

- **Cifragem:** CPF, CNS e número do documento estrangeiro com AES-256-GCM pelo `SecretBox` (versão da chave no primeiro byte).
  - A chave é uma **subchave própria para dados pessoais**, derivada da `DATA_ENCRYPTION_KEY` por HKDF (finalidade `pii`), separada da usada no segredo do MFA.
  - Dados associados: `patient:<tenant>:<id>:<campo>`. O texto cifrado copiado para outra linha ou campo não decifra. Na unificação (2.4.7), o identificador é decifrado e cifrado de novo para o cadastro correto.
- **Índice cego:** `HMAC-SHA256(BLIND_INDEX_KEY, "<campo>:<tenant>:<valor normalizado>")`, com o documento estrangeiro normalizado como `tipo:país:número`.
  - Permite busca exata e unicidade sem guardar o número em claro.
  - Com o tenant na entrada, o mesmo CPF em duas redes gera índices diferentes.
- **Chave nova `BLIND_INDEX_KEY`** (32 bytes, base64) no `.env`, separada da `DATA_ENCRYPTION_KEY`:
  - trocar a chave de cifragem não obriga a recalcular os índices;
  - o `pnpm setup` gera a chave em máquinas novas e a acrescenta a um `.env` existente;
  - sem ela, a API não sobe;
  - em produção, fica no cofre.
- **Risco conhecido:** só há 10⁹ CPFs possíveis. Quem tiver o banco **e** a `BLIND_INDEX_KEY` descobre os CPFs por força bruta. Por isso:
  - a chave nunca fica no banco, nos backups nem no repositório;
  - nada do que o banco guarda é derivado do CPF sem chave (veja a idempotência, 3.5);
  - o banco de produção terá cifragem em disco e backup cifrado.
- **Mascaramento calculado na API** depois de decifrar, só para quem tem `patients.read`. Nenhuma parte do número fica gravada em claro.
- **Rotação:** a da `DATA_ENCRYPTION_KEY` já é prevista pelo byte de versão. O chaveiro com mais de uma versão e o comando para cifrar de novo entram quando a primeira rotação for necessária.

### 3.3 Busca

- **Rota:** `POST /patients/search` com `{ query, birthDate?, includeInactive? }` → até 50 resultados, **sem cursor**.
- **A API decide pelo termo:**
  - **11 dígitos:** busca como CPF (se o dígito verificador for válido) **e** como telefone, e junta os resultados. Cerca de 1 celular em 100 passa no dígito verificador do CPF;
  - **15 dígitos** com dígito verificador válido → CNS;
  - **tipo + país + número** (campo próprio na tela) → documento estrangeiro;
  - **10 a 13 dígitos** (ou começando por `+`) → telefone;
  - **texto com pelo menos 3 letras** → nome civil ou social. Cada palavra do termo precisa aparecer no `search_name`; o resultado sai ordenado por semelhança (trigram) e depois por nome;
  - **outro formato** → `validation_failed` em `query`.
- **Busca global do shell** (Ctrl/⌘+K): usa o mesmo serviço e mostra só nome exibido, idade e máscara curta.
- **Desempenho (medido na C-06, 100 mil pessoas sintéticas, `test/perf`):** p95 da API de 47 ms no nome mais comum (truncado em 50), 40 ms em nome + sobrenome, 13 ms com data de nascimento e 10 ms por telefone.
  - **Achado:** com RLS, o PostgreSQL não usa o índice trigram, porque o operador `LIKE` (`textlike`) e a `similarity` não são *leakproof* e só podem ser avaliados depois do filtro de tenant. A busca por nome lê as linhas da rede (cerca de 4 ms a cada 10 mil pessoas). CPF, CNS, documento e telefone usam índice, porque a igualdade é *leakproof*.
  - **Plano B, se a base migrada passar de ~500 mil pessoas:** tabela de palavras do nome com índice B-tree e busca por prefixo com comparações `>=`/`<`, que são *leakproof*. Medir de novo com o tamanho real antes da migração do ERP (★).

### 3.4 Organização no NestJS

```
apps/api/src/core/
  crypto/      SecretBox (sai de core/auth), subchaves HKDF por finalidade, BlindIndex
  usage/       contadores por usuário gravados no banco (2.4.9)
apps/api/src/modules/
  patients/    cadastro, busca, duplicidade, unificação simples, identificadores, inativação
               guardians (vínculos), consents (livro-razão + "pode contatar?"), consent-terms
```

- **Regras de domínio em funções puras**, testadas sem banco: idade, papéis, pendências, responsável obrigatório, parentescos legais, duplicidade, ciclo e estado do consentimento.
- **Transações:** toda escrita roda numa transação de tenant (`TenantDb`). As operações com vínculos travam as duas pessoas em ordem fixa (2.4.4).
- **Consultas presas ao registro:** toda consulta de vínculo filtra também por `patient_id`; `:linkId` de outra pessoa → `resource.not_found`.
- **Serialização:** as respostas saem pelos esquemas do contrato; o texto cifrado e o índice nunca saem.
- **Logs:** `REDACT_PATHS` ganha `cpf`, `cns`, `foreignDocument`, `motherName`, `phone`, `query` e `email`.

### 3.5 Segurança aplicada e testes obrigatórios

- **Idempotência sem dado pessoal:**
  - nas rotas de paciente, a tabela `idempotency_keys` guarda só o status e o **id criado**; a repetição relê o cadastro;
  - o hash do corpo passa a ser HMAC com chave derivada (vale para todas as rotas, inclusive as do M01);
  - um job apaga as chaves vencidas (hoje elas ficam para sempre);
  - `Idempotency-Key` obrigatório em `POST /patients`, `POST /patients/:id/guardians` e `POST /patients/:id/consents`.
- **Cabeçalhos obrigatórios:** as rotas de paciente exigem `X-Unit-Id` e o cabeçalho anti-CSRF `X-SL-Requested-With` **também no GET**, e recusam `Sec-Fetch-Site: cross-site`. Um link externo aberto como navegação não grava "abriu o cadastro" em nome de outra pessoa.
- **MFA para todos (decisão 8):**
  - nova configuração de segurança da rede que exige MFA de **todos** os usuários, além dos papéis sensíveis;
  - a regra é reavaliada a cada requisição, como no M01;
  - não muda a sensibilidade das permissões, que tiraria `patients.*` da Recepção pela regra dos papéis.
- **Suíte de isolamento estendida.** Toda rota nova é testada com acesso cruzado:
  - entre tenants (404);
  - unidade ativa sem a permissão (403);
  - papel sem `patients.write` ou sem `patients.identifiers.reveal` (403);
  - **entre pessoas do mesmo tenant**: vínculo de outra pessoa, responsável que não é daquela pessoa e termo de outra finalidade.
- **Testes de concorrência:**
  - dois cadastros simultâneos com o mesmo CPF → um cria, o outro recebe `patient.cpf_duplicate` (a constraint única é a última barreira);
  - remoções simultâneas dos responsáveis de um menor → uma é recusada;
  - vínculos cruzados simultâneos → um é recusado.
- **Testes de vazamento:**
  - o CPF nunca aparece em claro **nem derivado sem chave** em nenhuma tabela, inclusive `idempotency_keys` e `audit_events`;
  - texto cifrado copiado para outra pessoa não decifra;
  - `sl_readonly` não lê as tabelas novas;
  - nenhuma URL do web leva termo de busca ou identificador (E2E inspecionando as requisições).
- **Contenção de papéis:** testes de que o Gerente cria e gere recepcionistas depois das permissões novas.

### 3.6 Permissões novas nos tenants que já existem

- **Problema:** o `db:seed` só insere permissões no catálogo; não altera papéis. Uma migração SQL também não serve:
  - as tabelas de papéis têm RLS forçado, sem política para o dono;
  - o código novo ainda não está no catálogo quando a migração roda.
- **Solução:**
  - o seed passa a registrar a **primeira vez** que insere cada código (`permissions.introduced_at`);
  - nessa primeira vez, concede o código, tenant a tenant (transação com `app.tenant_id`), aos **papéis do sistema** cuja regra o seleciona, usando `SYSTEM_ROLES` como fonte única;
  - pula o papel em que o administrador retirou a leitura do módulo (sem `patients.read`, não ganha escrita);
  - registra `role.updated` na auditoria, com o sistema como autor;
  - papéis personalizados não mudam (o administrador decide);
  - um código já introduzido nunca é concedido de novo, o que respeita o que o administrador retirou depois.
- **Onde o seed roda:** no `setup`, na CI e no deploy de produção (passo documentado).

### 3.7 Integração com o frontend (Codex)

- **Rotas:** menu "Atendimento → Pacientes" (rota `/pacientes`), com cadastro em páginas próprias (`/pacientes/novo`, `/pacientes/[id]`, `/pacientes/[id]/editar`), utilizáveis em tablet na recepção.
- **Fachada `apps/web/src/features/patients/data.ts`, do Claude:**
  - segue o padrão do `features/admin/data.ts`: corpo validado pelo contrato, `X-Unit-Id`, `Idempotency-Key` por envio;
  - como concentra regras de segurança, entra na lista proibida do Codex (`.ai/scope/codex.json`: `apps/web/src/features/*/data.ts`), e o Codex trabalha contra uma interface com mocks.
- **Formulário:**
  - esquemas do contrato (`zodResolver`);
  - máscaras de CPF, CNS, telefone e CEP;
  - campo de responsável que aparece sozinho quando a data de nascimento indica menor;
  - escolha do papel (paciente, responsável, pagador) com os campos exigidos de cada um;
  - diálogo de provável duplicidade antes de salvar;
  - pendências do cadastro em destaque.
- **Identificador completo:** fica só no estado do componente depois de "Mostrar completo" e some ao sair da página. Nada em `localStorage`, URL ou cache.
- **Consentimentos:** quadro por finalidade e canal com o estado atual e o "pode contatar?", botão para registrar alterações e histórico.
- **Configurações:**
  - "Termos de consentimento": rascunhos e versões por finalidade, com publicação;
  - "Limites de uso" (2.4.9);
  - "MFA para todos" (decisão 8).

## 4. Fase C — Contratos de API (`@sl/contracts` 0.3.0, aprovados; ajustes 0.3.1 a 0.3.3 no `CHANGELOG.md`)

Prefixo `/api/v1`, mesmas convenções do M01 (seção 4 do M01). Todas as rotas exigem sessão completa e o cabeçalho anti-CSRF (3.5); permissões na unidade da requisição.

- **Ajustes depois da aprovação** (detalhe no `.ai/contracts/CHANGELOG.md`):
  - **0.3.1:** `PATCH` com `guardians`, para a data de nascimento que torna a pessoa menor;
  - **0.3.2:** a revogação parcial mantém quem autorizou e o termo;
  - **0.3.3:** busca por nome com ao menos uma palavra de 3 letras; papéis com escrita ou "mostrar documentos" exigem a consulta.
- **Decisões da revisão final:**
  - **Unificação de duplicados** pode deixar o cadastro correto com mais de 4 responsáveis. É raro, e o limite vale para os vínculos novos.
  - **`sl_readonly`** continua lendo `audit_events` (decisão do M01, para diagnóstico). Os eventos de paciente têm só ids, nunca nome nem documento.
- **Decisão da revisão final, `X-Unit-Id`:** sem o cabeçalho, vale a unidade ativa da sessão, que o servidor já valida contra os vínculos, como em todo o M01. O web sempre envia o cabeçalho; exigir o envio não acrescentaria proteção.

### 4.1 Pessoas

| Rota | Permissão | Corpo → resposta | Observações |
|---|---|---|---|
| `POST /patients/search` | `patients.read` | `PatientSearchRequest` → `{ items: PatientListItem[], truncated: boolean }` | até 50, sem cursor; termo obrigatório (2.4.9); auditado; limites |
| `GET /patients/recent` | `patients.read` | → `{ items: PatientListItem[] }` | últimos 20 abertos pelo usuário |
| `POST /patients/duplicate-check` | `patients.write` | `PatientDuplicateCheckRequest` → `{ exact: PatientDuplicateCandidate \| null, possible: PatientDuplicateCandidate[] }` | `exact` = mesmo identificador |
| `POST /patients` | `patients.write` | `PatientCreateRequest` → `Patient` (201) | `Idempotency-Key`; responsáveis (existentes ou novos) e consentimentos iniciais opcionais no mesmo corpo |
| `GET /patients/:id` | `patients.read` | → `Patient` | grava `patient.viewed` e "últimos abertos"; conta no limite diário |
| `PATCH /patients/:id` | `patients.write` | `PatientUpdateRequest` (com `version`) → `Patient` | |
| `POST /patients/:id/reveal-identifiers` | `patients.identifiers.reveal` | → `PatientIdentifiers` | `Cache-Control: no-store`; auditado; limites |
| `POST /patients/:id/inactivate` | `patients.write` | `PatientInactivateRequest` (`reason`, `note?`, `deceasedOn?`, `duplicateOfId?`, `version`) → `Patient` | duplicado = unificação simples (2.4.7) |
| `POST /patients/:id/reactivate` | `patients.write` | `{ version }` → `Patient` | óbito só com `patients.write` de rede |

### 4.2 Responsáveis

| Rota | Permissão | Corpo → resposta |
|---|---|---|
| `POST /patients/:id/guardians` | `patients.write` | `GuardianLinkRequest` (`guardianId` **ou** `newGuardian`, `relationship`, `isLegal`, `isFinancial`, `acknowledgedDuplicateIds?`) → `GuardianLink`; `Idempotency-Key` |
| `PATCH /patients/:id/guardians/:linkId` | `patients.write` | `{ relationship?, isLegal?, isFinancial? }` → `GuardianLink` |
| `POST /patients/:id/guardians/:linkId/end` | `patients.write` | `{ reason }` → `GuardianLink` |

`Patient` já traz `guardians` (responsáveis ativos), `dependents` (de quem esta pessoa é responsável), `endedGuardians` (histórico) e `pendingIssues` (pendências de 2.4.2 e 2.4.4).

### 4.3 Consentimentos e termos

| Rota | Permissão | Corpo → resposta |
|---|---|---|
| `GET /patients/:id/consents` | `patients.read` | → `{ current: ConsentStatus[], history: ConsentEvent[] }` (`ConsentStatus` por finalidade e canal, já com o "pode contatar?") |
| `POST /patients/:id/consents` | `patients.write` | `ConsentRecordRequest` → `ConsentEvent` (201); `Idempotency-Key` |
| `GET /consent-terms` | `patients.read` | → `{ items: ConsentTerm[] }` (publicados; rascunhos só para `admin.settings.manage`) |
| `POST /consent-terms` | `admin.settings.manage` (rede) | `ConsentTermDraftRequest` (`purpose`, `body`) → `ConsentTerm` (rascunho, 201) |
| `POST /consent-terms/:id/publish` | `admin.settings.manage` (rede) | → `ConsentTerm` |

- **`ConsentRecordRequest`:**
  - `purpose`;
  - `channels` (conjunto completo depois do registro);
  - `termId` (obrigatório se houver canal; publicado e da mesma finalidade);
  - `givenBy` (`self`/`guardian`);
  - `givenByGuardianId` (responsável legal ativo daquela pessoa);
  - `method`.
- **No `POST /patients`**, o consentimento inicial dado por um responsável novo do mesmo corpo aponta para ele por posição (`givenByGuardianIndex`).

### 4.4 Esquemas principais

- **`PatientListItem`:** id, `displayName`, birthDate, age, isMinor, `cpfHint` (máscara curta), registeredUnitName, status, hasPendingIssues. **Sem o nome civil.**
- **`Patient`:**
  - tudo de `PatientListItem`;
  - fullName, socialName, isPatient, sex, motherName, motherUndeclared, `cpfPending` ("ainda sem CPF"), `cnsHint`;
  - foreignDocument (tipo, país, 2 últimos caracteres);
  - phones (número, WhatsApp), email, address, notes;
  - inactivation: motivo, data, observação, `duplicateOfId`, `deceasedOn`;
  - guardians, dependents, endedGuardians, pendingIssues;
  - version, createdAt/By, updatedAt/By.
- **`PatientCreateRequest` / `PatientUpdateRequest`:**
  - campos de 2.4.2, com os validadores de CPF, CNS, telefone, CEP e UF;
  - `guardians?` (até 4, com `newGuardian`) e `initialConsents?`, só na criação;
  - `acknowledgedDuplicateIds?`.
- **`Problem` ganha dois campos opcionais:**
  - `existingId` (uuid), nos códigos de identificador duplicado;
  - `duplicates` (`PatientDuplicateCandidate[]`), em `patient.possible_duplicate`.
  - O `errors[].path` aponta o campo certo também nas pessoas aninhadas (ex.: `guardians.0.newGuardian.cpf`).
- **Validadores novos em `br.ts`:** `CpfSchema` (aceita máscara e normaliza para 11 dígitos), `CnsSchema`, `BrPhoneSchema` (E.164) e `CepSchema`.
- **Catálogos com rótulos pt-BR:** `PATIENT_SEX`, `GUARDIAN_RELATIONSHIPS` (com os parentescos que podem ser legais), `CONSENT_PURPOSES`, `CONSENT_CHANNELS`, `CONSENT_METHODS`, `INACTIVATION_REASONS` e `FOREIGN_DOCUMENT_TYPES`.
- **`ConsentTerm`:** id, purpose, version, status, body, `controllers` (CNPJ e razão social gravados na publicação) e `controllersOutdated` (há CNPJ ativo fora da versão publicada; decisão 9).
- **`SecuritySettings`** ganha `mfaRequiredForAll` e os limites de uso de 2.4.9.

### 4.5 Códigos de erro novos

| Código | Status | Uso |
|---|---|---|
| `patient.cpf_duplicate` | 409 | CPF já cadastrado na rede (`existingId`; campo conforme a pessoa do corpo) |
| `patient.cns_duplicate` | 409 | CNS já cadastrado na rede (`existingId`) |
| `patient.foreign_document_duplicate` | 409 | documento estrangeiro já cadastrado (`existingId`) |
| `patient.possible_duplicate` | 409 | candidatos não confirmados (`duplicates`) |
| `patient.guardian_required` | 422 | menor sem responsável legal ativo (campo `guardians`) |
| `patient.guardian_invalid` | 422 | responsável inativo, a própria pessoa, dependente dela, parentesco que não pode ser legal ou limite de 4 |
| `patient.last_legal_guardian` | 409 | ação que deixaria um menor sem responsável legal (2.4.4) |
| `patient.inactive` | 409 | alterar pessoa inativa |
| `patient.invalid_duplicate_target` | 422 | cadastro correto inativo, igual ou também duplicado |
| `patient.usage_limit_reached` | 429 | limite de 2.4.9 ou de "mostrar completo" (`retryAfterSeconds`) |
| `consent.guardian_required` | 422 | consentimento de menor sem o responsável legal (campo `givenByGuardianId`) |
| `consent.term_invalid` | 422 | termo em rascunho ou de outra finalidade (campo `termId`) |
| `resource.version_conflict` | 409 | genérico: registro alterado por outra pessoa (campo `version`) |

### 4.6 Auditoria

- **Ações novas:**
  - `patient.searched` (`changes.kind`, `results`);
  - `patient.created`;
  - `patient.updated` (`changes.fields`);
  - `patient.viewed`;
  - `patient.identifiers_revealed`;
  - `patient.duplicate_acknowledged` (`changes.candidates`);
  - `patient.inactivated` (`changes.reason`);
  - `patient.marked_duplicate` (`changes.duplicateOfId`, `moved`);
  - `patient.reactivated`;
  - `patient.guardian_linked`;
  - `patient.guardian_updated`;
  - `patient.guardian_ended`;
  - `patient.consent_recorded` (`changes.purpose`, `channels`, `givenBy`);
  - `patient.usage_limit_reached` (`changes.bucket`);
  - `consent_term.drafted`;
  - `consent_term.published`.
- **Tipos de entidade novos** em `AUDIT_ENTITY_TYPES`: `patient`, `patient_guardian` e `consent_term`.
- **Rótulos e campos:** todas as ações com rótulos em `AUDIT_ACTION_LABELS` e campos permitidos em `AUDIT_CHANGE_FIELDS`.
- **Sem nome:** `entity_label` fica vazio para pacientes (2.4.11).

## 5. Decisões do proprietário (aprovadas em 12/11/2026)

| # | Pergunta | Recomendação do Claude | Decisão do proprietário |
|---|---|---|---|
| 1 | O cadastro de pacientes é **único na rede** (achado e atendido em qualquer unidade)? | **Sim.** É o que permite vender em uma unidade e aplicar em outra (M10) e impede o mesmo CPF duas vezes. | ✅ Sim |
| 2 | **Empresas** (vacinação in company, convênios) entram como clientes? | **Fora do M02.** Se a rede atende empresas, elas entram junto com vendas (M05), onde há contrato e faturamento. | ✅ **A rede atende empresas**; entram com vendas (M05). Registrado no `ROADMAP.md` |
| 3 | Menor de 18 anos **exige responsável legal** cadastrado (mãe, pai, tutor ou guardião judicial)? | **Sim**, pelo menos um, informado no próprio cadastro. Avó ou outro parente entra só como responsável financeiro; mãe adolescente gera só aviso. | ✅ Sim |
| 4 | Campos exigidos: CPF e telefone? | **Sim** para paciente adulto e responsável legal; menor sem CPF. | ✅ **CPF obrigatório para todos**, inclusive menores. Exceções: estrangeiro com documento, e menor sem o número em mãos marcado "ainda sem CPF" (gera pendência). Telefone obrigatório para todo maior de idade (2.4.2) |
| 5 | O **Gerente** edita pacientes e pode mostrar o CPF completo? | **Sim.** Além de corrigir cadastros, é necessário para ele continuar criando e gerindo recepcionistas (regra de contenção do M01). Caixa e Aplicador ficam **sem acesso** no M02 e recebem a consulta com vendas (M05) e aplicações (M08). | ✅ Sim |
| 6 | Consentimentos: as duas finalidades (lembretes de vacinação; ofertas e promoções) sempre por autorização expressa? A autorização dada pelo responsável **perde efeito aos 18 anos**? | **Sim às duas.** Os textos dos termos nascem como rascunho e precisam da assessoria jurídica antes de serem publicados. | ✅ Sim |
| 7 | A busca **exige um termo**, mostra até 50 resultados e tem limites diários por usuário? | **Sim.** Dificulta copiar a base inteira por uma conta invadida; listas completas ficam para os relatórios (M12), com permissão própria. Os limites são ajustáveis em Configurações. | ✅ Sim |
| 8 | Criar a opção **"MFA para todos os usuários"** e ligá-la quando? | **Criar no M02 e ligar antes do primeiro uso com dados reais.** Com dados de pacientes, a Recepção passa a ter acesso a dados pessoais de saúde. Hoje ela entra só com senha (decisão da homologação do M01). | ✅ Sim |
| 9 | As unidades são todas do **mesmo CNPJ** (ou do mesmo dono), ou há unidades de donos diferentes (franquias)? | **Informação para a LGPD.** | ✅ **Mesmos donos, CNPJs diferentes.** Cada CNPJ é controlador; os termos nomeiam todos os CNPJs; aviso de privacidade e acordo entre os CNPJs pela assessoria jurídica (2.5) |

Sem dependência nova: cifragem, subchaves e índice cego usam `node:crypto`; `pg_trgm` vem com o PostgreSQL. Sem serviço pago.

## 6. Plano de execução (fases D–J)

| Tarefa | Responsável | Conteúdo | Depende de |
|---|---|---|---|
| C-05 ✅ 12/11/2026 | Claude | Contratos 0.3.0 (código), migração (tabelas de 3.1, `pg_trgm`, RLS, `REVOKE` do `sl_readonly`, livros-razão com gatilho), concessão das permissões novas pelo seed (3.6), `BLIND_INDEX_KEY` no `setup`/`env`, `core/crypto` (subchaves HKDF, índice cego), idempotência sem dado pessoal e limpeza das chaves vencidas, `core/usage`, "MFA para todos" nas configurações, escopo do Codex (`features/*/data.ts`) | aprovação |
| C-06 ✅ 12/11/2026 | Claude | APIs de 4.1–4.3, regras de 2.4, unificação simples, "pode contatar?", auditoria, suíte de isolamento (inclusive entre pessoas), testes de concorrência, cifragem e vazamento; pessoas fictícias no `admin:bootstrap --demo` (CPFs gerados pelo script, sem lista externa); medição da busca com 100 mil pessoas | C-05 |
| T-0005 ✅ 12/11/2026 | Codex | Telas de pacientes sobre os contratos, com mocks: busca e últimos abertos, cadastro e edição (papéis, máscaras, responsável para menor, provável duplicidade, pendências), detalhe (dados, responsáveis e dependentes, inativação e marcação de duplicado, mostrar identificadores), busca global | contratos 0.3.0 |
| T-0006 ✅ 12/11/2026 | Codex | Consentimentos no cadastro (quadro por finalidade e canal, registro, histórico) e Configurações (termos, limites de uso, MFA para todos) | T-0005 |
| C-07 ✅ 12/11/2026 | Claude | Fachada `features/patients/data.ts` e integração com a API real. E2E de ponta a ponta: cadastro de criança com a mãe, CPF repetido, provável duplicidade, consentimento pelo responsável e revogação parcial, edição simultânea, limite de busca, busca sem dado na URL. Atualização do roteiro de teste do README | C-06, T-0005, T-0006 |
| Revisão ✅ 12/11/2026 | Claude + revisão independente | Segurança/LGPD e funcional, como no M01 | C-07 |
| J ✅ 12/11/2026 | Proprietário | Homologação do M02 | Revisão |

T-0005 corre em paralelo com C-05 e C-06 (o Codex trabalha sobre os contratos e mocks, o Claude sobre a API), sem conflito de arquivos.

## 7. Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Vazamento do banco expor CPFs | Cifragem por campo com subchave própria; índice cego com chave fora do banco; nada derivado do CPF sem chave (idempotência incluída); `sl_readonly` sem acesso; cifragem em disco e backups cifrados em produção |
| Cópia em massa da base por conta comprometida | Termo obrigatório, 50 resultados sem paginação, limites por usuário no banco, auditoria das buscas e de quem abriu cada cadastro, máscara curta, "MFA para todos" antes da produção |
| Descobrir CPF pela busca (testar números) | Máscara sem os dígitos-base, limite diário de buscas por identificador sem resultado, auditoria por tipo de busca |
| Duplicidade de crianças marcadas "ainda sem CPF" | Aviso por nome + nascimento + mãe, confirmação auditada, unificação simples; unificação completa antes da migração do ERP |
| Menor sem responsável legal por caminho lateral | Regra aplicada em todas as operações de 2.4.4, travas das duas pessoas em ordem fixa, pendência visível no caso de óbito do responsável |
| Dado clínico digitado em observações | Aviso fixo na tela, limite de 500 caracteres, campo fora das buscas; dado clínico só no M08, com permissão clínica |
| Textos de consentimento sem validade jurídica | Termos nascem como rascunho; só versão publicada recebe consentimento; pendência de assessoria registrada antes da produção |
| Busca por nome lenta com a base migrada do ERP | Medido na C-06: p95 ≤ 50 ms com 100 mil pessoas (sem o índice trigram, que o RLS não usa; 3.3). 50 resultados no máximo. Plano B (palavras com B-tree) e nova medição com o tamanho real antes da migração (★) |
