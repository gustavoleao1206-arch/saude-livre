# Marco ★ — MIG-01 Importação de pacientes do SuaERPWeb

> **Fases A (análise), B (arquitetura) e C (contratos) — PROPOSTAS em 25/11/2026**, aguardando as decisões D1 a D9 do proprietário (seção 5). Decisão técnica em ADR-0020 (proposto).
>
> **Início autorizado pelo proprietário em 25/11/2026** ("Importador"), depois de saber que a base real ainda não pode entrar no CRM: não há produção, e os documentos da LGPD e o "MFA para todos" estão pendentes (`ROADMAP.md`).
>
> **Escopo:** só pacientes e responsáveis. Histórico de vacinas, vendas, pacotes e saldos são as próximas importações do marco ★.
>
> Autor: Claude · 25/11/2026.

## 1. Objetivo

Levar o cadastro de pacientes de cada unidade do SuaERPWeb para o cadastro único da rede (M02), sem perder ninguém e sem inventar dado:
- cada paciente do relatório vira uma pessoa no CRM, ou se liga à pessoa que já existe na rede pelo CPF;
- cada menor recebe a mãe como responsável legal;
- o que falta entra como **pendência do M02**, para a recepção completar no atendimento (o M02 já foi desenhado para isso, 2.4.2);
- o código do SuaERPWeb fica guardado, para rodar de novo sem duplicar e para ligar o histórico de vacinas na próxima importação.

O importador fica pronto e testado **só com dados fictícios**. A base real entra quando houver produção e os requisitos da LGPD (seção 6).

## 2. Fase A — Análise

### 2.1 O arquivo de origem

Relatório de pacientes do SuaERPWeb, um por unidade, com 16 colunas: `CLICODIGO`, `CLINOME`, `CLIDATANASCIMENTO`, `CLIDATACADASTRO`, `CLETELEFONE`, `CLECELULAR`, `CLECELULAR2`, `CLIMEDICO`, `CLIINDICADOPOR`, `CLICONHECEUCOMO`, `CLEBAIRRO`, `CIDNOME`, `CLICPFCNPJ`, `CLICARTAOSUS`, `CLINOMEMAE`, `CLIEMAIL`.

**Inventário do relatório real da unidade de Maceió (exportado em 20/11/2026), só com contagens.** O arquivo não entra no repositório nem no ambiente de desenvolvimento. A análise foi feita fora do projeto, a pedido do proprietário.

| Achado | Quantidade | Tratamento |
|---|---|---|
| Linhas · pacientes distintos | 2.380 · 2.370 (10 linhas repetidas, mesmo código) | consolidar pelo código (2.3) |
| CPF que perdeu os zeros à esquerda (a planilha tratou como número) | 863 | completar com zeros e conferir os dígitos |
| Sem CPF | 51 (42 menores de 12 anos, 6 de 12 a 17, 3 adultos) | menor: "ainda sem CPF"; adulto: pendência |
| CNPJ no campo do CPF (empresas atendidas) | 3 | fora; vão para "empresas clientes" (Etapa 4b) |
| Menores de 18 anos | 1.559 (1.422 com menos de 12) | mãe como responsável legal (2.4) |
| Mães distintas dos menores (mesmo nome e mesmo celular) | 1.336, das quais 59 também são pacientes | uma pessoa por mãe; irmãos ligados a ela |
| Mesmo nome de mãe com celulares diferentes | 7 | duas pessoas; provável duplicidade no relatório |
| Pacientes que dividem o celular com outro paciente | cerca de 900 | família; não é duplicidade |
| Pessoas sem celular válido | 14: 7 sem telefone, 1 só com fixo, 2 com celular antigo sem o 9, 4 com número inválido ou estrangeiro | 2.3 e D4 |
| E-mail malformado | 33 (16 se corrigem tirando espaço ou trocando vírgula por ponto) | 2.3 |
| Sexo | não vem no relatório | D1 |
| Cartão SUS (CNS) | vazio em todos | — |
| Médico, indicação e "como conheceu" | 13% preenchido, texto livre, com nomes, convênios e números de carteirinha | D6 |
| Endereço | só bairro e cidade (87% Maceió) | importar os dois |
| Data de cadastro no SuaERPWeb | de 29/06/2022 a 13/11/2026 | guardar como "cliente desde" (3.1) |

**Consulta externa feita pelo proprietário em 20/11/2026 (birô comercial), fora do sistema:** 4 titulares de CPF falecidos e 14 datas de nascimento diferentes da Receita. O importador não usa esses dados (D8).

### 2.2 Dentro e fora do escopo

**Dentro:**
- leitura do relatório, conversão e validação (2.3);
- pessoas, mães, vínculos de responsável e o código do SuaERPWeb (2.4, 3.1);
- duplicidade dentro do arquivo e contra a rede (2.5);
- simulação, gravação e relatório (2.6);
- a pendência "sem data de nascimento" também para o responsável legal (3.2), porque a importação cria responsáveis sem a data.

**Fora:**
- **consentimentos:** nenhum é criado. No M02, sem registro não há autorização, e o "pode contatar?" responde não a todos os importados até a autorização ser colhida;
- histórico de vacinas (M08), vendas, pacotes e saldos: próximas importações do marco ★, que vão usar o código guardado aqui;
- empresas (as 3 linhas com CNPJ);
- tela de importação: é um comando de terminal (ADR-0020);
- dados de terceiros (D8).

### 2.3 Conversão das colunas

| SuaERPWeb | CRM (M02) | Regra |
|---|---|---|
| `CLICODIGO` | código legado (3.1) | obrigatório; linha sem código é recusada. Código repetido: as linhas se juntam, com o primeiro valor preenchido de cada coluna, e as diferenças vão ao relatório |
| `CLINOME` | nome civil | espaços aparados e simples, NFC; regra do nome do M02 (2 a 150 caracteres, letras, espaço, apóstrofo, hífen e ponto). Inválido: linha recusada. Caixa: D3 |
| `CLIDATANASCIMENTO` | data de nascimento | `dd/mm/aaaa`, com ou sem hora, ou `aaaa-mm-dd`. Inválida, futura ou anterior a 1900: vazia, com pendência |
| (não vem) | sexo | vazio, com pendência "paciente sem o sexo informado". Se o relatório trouxer uma coluna de sexo (`M`/`F`), ela é lida (D1) |
| `CLICPFCNPJ` | CPF | só dígitos. 14 dígitos: CNPJ, linha fora. Até 10 dígitos: zeros à esquerda até 11. Dígitos verificadores inválidos ou sequência repetida: sem CPF, com aviso. Menor sem CPF: "ainda sem CPF" |
| `CLICARTAOSUS` | CNS | validação oficial; inválido é descartado, com aviso |
| `CLINOMEMAE` | nome da mãe | em todos. No menor, também cria ou liga a mãe como responsável legal (2.4) |
| `CLECELULAR`, `CLECELULAR2`, `CLETELEFONE` | telefones 1 e 2 | `normalizePhone` dos contratos (E.164), celulares primeiro, até dois, sem repetir. Celular antigo sem o 9: D4. Inválido ou estrangeiro sem `+`: descartado, com aviso. WhatsApp: D5. **No menor, os telefones vão para a mãe** (o M02 diz que o menor usa o do responsável) |
| `CLIEMAIL` | e-mail | minúsculas, sem espaços, vírgula vira ponto. Inválido depois disso: descartado, com aviso. No menor, vai para a mãe |
| `CLEBAIRRO`, `CIDNOME` | bairro, cidade | como vierem (até 80 caracteres). UF e CEP não vêm |
| `CLIDATACADASTRO` | "cliente desde" (3.1) | não vira a data de criação do cadastro no CRM |
| `CLIMEDICO`, `CLIINDICADOPOR`, `CLICONHECEUCOMO` | — | D6 |
| (comando) | unidade do cadastro | a unidade informada no comando |

**Planilha salva pelo Excel:** números longos podem sair em notação científica (`8,29E+10`), o que apaga dígitos. O comando recusa o arquivo quando encontra esse formato em CPF ou telefone e diz como corrigir (formatar as colunas como texto antes de salvar).

### 2.4 Mães e famílias

- **Menor:** menos de 18 anos na data da importação, no fuso da unidade (mesma regra do M02).
- **Vínculo:** parentesco "mãe", legal (D2 define se também é financeiro).
- **A mesma mãe:** mesmo nome normalizado e mesmo celular. Irmãos ficam ligados a uma pessoa só. O nome sozinho nunca liga ninguém.
- **Mãe que também é paciente no arquivo** (adulta, com o mesmo nome normalizado e o mesmo celular): a mãe é esse cadastro.
- **Mãe que já está na rede** (pessoa ativa com o mesmo nome normalizado e o mesmo telefone): a mãe é essa pessoa, e o cadastro dela não muda.
- **Mãe nova:** pessoa que não é paciente (`isPatient = false`), com nome, telefones e e-mail da criança. Fica com as pendências "sem CPF" e "sem data de nascimento" (3.2). No arquivo real são cerca de 1.277.
- **Menor sem nome da mãe:** fica sem responsável, com a pendência "menor sem responsável legal", que já existe. No arquivo real não há nenhum.
- **Mesmo nome de mãe com celulares diferentes:** são duas pessoas, e o relatório aponta a provável duplicidade para a recepção unificar.

### 2.5 Duplicidade

- **Dentro do arquivo:**
  - mesmo código: uma linha só (2.3);
  - mesmo CPF em códigos diferentes: uma pessoa, com os dois códigos ligados a ela.
- **Contra a rede:**
  - **CPF já cadastrado** (por outra unidade ou pela tela, durante a operação em paralelo): se o nome tem alguma palavra em comum com o da pessoa da rede (`sharesNameWord`), o código é ligado a ela **sem alterar o cadastro**, e as diferenças vão ao relatório. Se não tem, a linha é recusada como "CPF de outra pessoa", provável erro de digitação;
  - **sem CPF:** quando há candidato pela regra de provável duplicidade do M02 (2.4.3), o cadastro é criado mesmo assim e aparece no relatório para a recepção decidir (D7);
  - **código já importado:** a linha é pulada. Assim, rodar o comando de novo só cria o que falta.

### 2.6 Execução

- **Comando de terminal**, como o `catalog:import-vaccines`, rodado por quem opera o servidor. Não há rota na API nem tela (ADR-0020).
- **Simulação por padrão:** sem `--apply`, nada é gravado. Com `--apply`, o comando mostra os totais e pede confirmação.
- **Uma transação por família** (a mãe e os filhos) ou por pessoa avulsa. Uma falha não desfaz o resto, e a nova execução retoma de onde parou.
- **Relatório sem nome nem CPF:** código do SuaERPWeb, situação (criado, ligado, pulado, recusado), id no CRM e códigos de aviso.
- **Auditoria:** os mesmos eventos do cadastro pela tela (pessoa e vínculo), sem ator e com `changes.origin = 'import:suaerpweb'`, como a importação do catálogo. Mais um evento de resumo por execução, com os totais e o SHA-256 do arquivo.
- **Arquivo:** lido do caminho informado e nunca copiado. O comando recusa um caminho dentro do repositório, para o arquivo não acabar no Git.

### 2.7 Base legal (a validar com a assessoria jurídica)

- Levar o cadastro de um sistema para outro, para continuar o atendimento, usa a mesma base do M02 (2.5): **tutela da saúde** em serviço de saúde (LGPD, art. 11, II, "f") e a obrigação de registrar as vacinas aplicadas. Não depende de consentimento.
- **Controlador:** se o CNPJ dono da base no SuaERPWeb for diferente do CNPJ da unidade no CRM, a importação é uso compartilhado entre controladores do mesmo grupo (decisão 9 do M02; art. 11, § 4º). Isso fica coberto pelo acordo entre os CNPJs, já pendente no `ROADMAP.md`.
- **Dados de terceiros ficam fora** (D8), na mesma linha do ADR-0012, que preferiu a fonte oficial a um birô comercial.
- **Nenhum consentimento é presumido** na importação (2.2).

## 3. Fase B — Arquitetura

### 3.1 Modelo de dados: `patient_legacy_refs`

| Coluna | Tipo | Observação |
|---|---|---|
| `tenant_id` | uuid | RLS; FKs compostas como no resto do banco |
| `id` | uuid (v7) | |
| `patient_id` | uuid | FK `(tenant_id, patient_id)` para `patients` |
| `source` | text | `CHECK (source IN ('suaerpweb'))` |
| `source_unit_id` | uuid | FK para `units`: a unidade de onde veio o relatório |
| `legacy_code` | text | 1 a 40 caracteres |
| `legacy_registered_on` | date, nulo | "cliente desde" (`CLIDATACADASTRO`) |
| `import_run_id` | uuid | identifica a execução (o mesmo id do evento de resumo) |
| `created_at` | timestamptz | |

- **Únicos:** `(tenant_id, source, source_unit_id, legacy_code)`. A unidade entra na chave, o que serve tanto para código único na rede quanto por unidade (D9). Índice por `(tenant_id, patient_id)`.
- **Só inserção.** Não há `UPDATE` nem `DELETE` para `sl_app` nem para o comando. O `sl_readonly` fica sem acesso, como nas tabelas do M02.
- **Unificação de duplicados:** a referência continua na pessoa original. Quem lê segue `duplicate_of_id`, como a lista do CRM já faz (ADR-0017).
- Leitura pela API (para mostrar o código antigo na ficha durante a operação em paralelo) fica fora agora; pode virar pedido depois.

### 3.2 Mudança no M02: responsável legal sem data de nascimento

- Hoje, a pendência `birth_date_missing` só vale para paciente (`pendingIssuesOf`). A tela exige a data do responsável legal no cadastro, mas um responsável criado pela importação não teria a pendência.
- Proposta: a pendência passa a valer também para quem é responsável legal efetivo de alguém. É o mesmo código e o mesmo rótulo ("Sem data de nascimento"), **sem mudar os contratos**. A leitura do cadastro passa a calcular se a pessoa tem dependente com vínculo legal efetivo.

### 3.3 Código

```
apps/api/src/modules/patients/legacy-import/
  csv.ts          leitor de CSV próprio (RFC 4180; separador ; ou ,; UTF-8 com ou sem BOM, ou Windows-1252)
  suaerpweb.ts    colunas do relatório e conversão de cada linha (2.3)
  normalize.ts    nome, CPF, CNS, telefone, e-mail e data (funções puras)
  plan.ts         consolidação, famílias e "criar × ligar × pular × recusar" (puro, sobre um retrato da rede)
  apply.ts        gravação por família com PatientStore (cifragem e índice cego), nameColumns e auditoria
  report.ts       relatório sem dado pessoal
apps/api/src/scripts/patients-import-suaerpweb.ts   o comando
apps/api/test/support/suaerpweb-fixture.ts          massa fictícia no formato do relatório
apps/api/test/patients/legacy-import.e2e.test.ts    integração com o banco
```

- **Sequência:** ler e converter (2.3) → consolidar códigos → consultar a rede, só leitura (CPFs pelo índice cego, telefones das mães, candidatos de duplicidade e códigos já importados) → montar o plano → mostrar os totais → com `--apply` e confirmação, gravar por família → relatório e evento de resumo.
- **Cifragem:** pelo mesmo código da API (`PatientStore.identifierColumns`, `PiiCipher`, `BlindIndex`), como manda o ADR-0009. O comando recusa rodar sem `DATA_ENCRYPTION_KEY` e `BLIND_INDEX_KEY`. Em produção, ele roda onde a API roda, com as chaves do cofre.
- **Conexão:** `DATABASE_MIGRATION_URL` e `runInTenantTransaction`, como a importação do catálogo. A unidade precisa estar ativa e pertencer à rede.
- **Concorrência com o uso da tela:** ligar uma mãe que já existe trava as duas pessoas em ordem fixa (`PatientStore.lock`), como os vínculos pela API.
- **Sem dependência nova:** leitor de CSV próprio e `TextDecoder` para Windows-1252.

### 3.4 Testes

- **Unidade:**
  - leitor de CSV: BOM, separador, aspas, quebra de linha dentro de aspas, Windows-1252 e notação científica;
  - normalização: CPF com zeros, CNPJ, CPF inválido, celular sem o 9, número estrangeiro, e-mail e datas;
  - plano: irmãos, mãe que é paciente, mãe já na rede, mãe com dois celulares, código repetido com diferença, CPF repetido no arquivo, CPF de outra pessoa na rede, menor sem mãe, código já importado.
- **Integração (banco):**
  - a simulação não grava nada;
  - o CPF gravado é achado pela busca da API, como num cadastro pela tela;
  - rodar duas vezes dá o mesmo resultado (idempotência);
  - CPF já cadastrado liga o código sem alterar a pessoa;
  - nenhum consentimento é criado, e o "pode contatar?" responde não;
  - pendências esperadas, inclusive a da seção 3.2;
  - auditoria sem nome e relatório sem nome nem CPF;
  - `patient_legacy_refs` entra na suíte de RLS e de isolamento entre redes.
- **Massa fictícia:** um gerador de CSV no formato do relatório, com os mesmos defeitos do inventário (2.1) em proporções parecidas. Nenhum dado do arquivo real é copiado.
- **Desempenho:** medir com 100 mil linhas fictícias; meta de até 15 minutos.

## 4. Fase C — Contratos

- **Sem rota nova e sem mudança nos contratos.** O OpenAPI não muda. A pendência da seção 3.2 reaproveita o código `birth_date_missing`.
- **Comando:**

```
pnpm --filter @sl/api patients:import-suaerpweb --file <caminho.csv> --unit-id <id> [opções]
  --tenant-id <id>     rede de destino (obrigatório quando o banco tem mais de uma)
  --apply              grava; sem ele, só simula
  --yes                confirma sem perguntar (obrigatório fora de um terminal)
  --report <caminho>   onde gravar o relatório (padrão: ao lado do arquivo, permissão 0600)
  --help
```

- **Saída na tela:** só totais (linhas lidas, pessoas a criar, mães a criar, códigos a ligar, pulados, recusados, pendências por tipo e avisos por tipo).
- **Relatório (CSV):** `codigo_suaerpweb; situacao; id_crm; avisos`.
  - Situações: `criado`, `ligado`, `pulado`, `recusado`.
  - Avisos: `linha_repetida`, `linha_repetida_com_diferenca`, `cpf_completado`, `cpf_invalido`, `cnpj`, `cpf_de_outra_pessoa`, `cns_invalido`, `nascimento_invalido`, `nome_invalido`, `telefone_descartado`, `celular_sem_9`, `email_corrigido`, `email_descartado`, `mae_ja_na_rede`, `mae_com_varios_celulares`, `menor_sem_mae`, `provavel_duplicidade`, `ja_importado`.

## 5. Decisões do proprietário

| # | Pergunta | Recomendação do Claude | Decisão do proprietário |
|---|---|---|---|
| D1 | O relatório não traz o **sexo**, que o M02 exige do paciente e que entra no calendário vacinal. Exportar de novo do SuaERPWeb com essa coluna? | **Sim.** Sem ele, todos os pacientes entram com a pendência "sem o sexo informado". O importador lê a coluna se ela vier. Nada de deduzir o sexo pelo nome. | — |
| D2 | O vínculo da mãe importada é **legal e financeiro**, ou só legal? | **Legal e financeiro.** Hoje é a mãe quem traz e paga; a recepção ajusta quando for diferente. | — |
| D3 | Os nomes vêm **em maiúsculas**. Converter para "Maria da Silva"? | **Sim**, com "da", "de", "do", "das", "dos" e "e" em minúsculas. Melhora as telas e as mensagens; a recepção corrige o que sair errado. | — |
| D4 | **Celular antigo sem o 9** (10 dígitos começando com 6 a 9 depois do DDD): acrescentar o 9? | **Sim.** É a regra nacional de 2016; os fixos (2 a 5) não mudam. | — |
| D5 | Marcar algum telefone como **WhatsApp**? | **Não.** O relatório não diz; a recepção marca no atendimento. | — |
| D6 | **Médico, indicação e "como conheceu"**: importar? | **Não agora.** São textos livres com nomes, convênios e números de carteirinha. Ficam no SuaERPWeb, em modo leitura durante a virada, e voltam padronizados quando o M11 tiver o campo "origem". | — |
| D7 | Paciente **sem CPF** com **provável duplicidade** na rede: unificar sozinho? | **Não.** Criar e listar no relatório. A recepção usa "marcar como duplicado", que já existe. | — |
| D8 | Usar **dados de terceiros** (a consulta do birô comercial de 20/11)? | **Não.** O importador lê só o que veio do SuaERPWeb, na linha do ADR-0012. Os 4 óbitos e as 14 datas divergentes viram tarefa da recepção depois da importação: inativar com a data do óbito e conferir a data com o documento. | — |
| D9 | O código do SuaERPWeb (`CLICODIGO`) é único na rede toda ou por unidade? | **Informação.** A tabela usa unidade + código, o que serve aos dois casos. | — |

Sem serviço pago e sem dependência nova.

## 6. Plano de execução (fases D–J)

| Tarefa | Responsável | Conteúdo | Depende de |
|---|---|---|---|
| C-21 | Claude | Migração (`patient_legacy_refs`, RLS, privilégios), pendência da seção 3.2, módulo `legacy-import`, comando, relatório, massa fictícia, testes de unidade, integração, isolamento e desempenho | aprovação das decisões |
| Revisão | Claude + revisão independente | Segurança e LGPD (arquivo, relatório, auditoria, cifragem) e funcional (regras de 2.3 a 2.5) | C-21 |
| Ensaio | Proprietário + Claude | Rodar com o relatório real **anonimizado** (nomes, CPFs, telefones e e-mails trocados por fictícios, mantendo famílias e defeitos), num ambiente de homologação. É o passo 5 do plano de migração do `DIAGNOSTICO_INICIAL.md` | revisão; ambiente de homologação |
| J | Proprietário | Homologação do importador | ensaio |
| Importação real | Proprietário (operador) | Por unidade, em produção | J; produção; documentos da LGPD; "MFA para todos" ligado |

Não há tarefa do Codex: não há tela.

## 7. Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Arquivo real no Git ou no ambiente de desenvolvimento | O comando recusa caminho dentro do repositório; os testes só usam a massa fictícia; o arquivo real só vai para homologação depois de anonimizado |
| Importar duas vezes | Código legado único; a nova execução só cria o que falta |
| Ligar a criança à mãe errada | Só com nome **e** celular iguais; casos ambíguos vão ao relatório |
| CPF digitado errado no SuaERPWeb, igual ao de outra pessoa da rede | Sem palavra em comum no nome: linha recusada e listada para conferência |
| Dígitos perdidos pelo Excel (zeros à esquerda, notação científica) | Zeros completados com conferência dos dígitos; notação científica recusa o arquivo com a instrução de correção |
| Vazamento pelo relatório ou pela tela | Relatório e saída sem nome, CPF ou telefone; permissão 0600; auditoria sem nome |
| Mensagem a quem não autorizou | Nenhum consentimento é criado; o "pode contatar?" responde não até a autorização ser colhida |
| Importação interrompida no meio | Transação por família; a nova execução retoma pelos códigos já gravados |
| Muitas pendências para a recepção | Totais por tipo na simulação; a reexportação com o sexo (D1) zera a maior delas |
