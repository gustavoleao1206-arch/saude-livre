# Roteiro — carga dos pacientes do SuaERPWeb na produção (MIG-01, ADR-0023)

É uma carga única dos pacientes reais do relatório do SuaERPWeb (a planilha enriquecida, aba "Pacientes") na produção. **Quem roda é quem tem acesso à VPS** (Thiago ou Gustavo). O arquivo tem dados pessoais (LGPD). Por isso:

- ele não passa por e-mail, chat ou pasta do iCloud;
- ele não fica no servidor depois da carga;
- ninguém abre o arquivo no servidor;
- o comando não mostra dados, só contagens.

Nos comandos abaixo, `<container>` é o container da aplicação no Coolify (`docker ps`), e `<data>` é a data do dia (`AAAA-MM-DD`).

## 0. Pré-requisitos (sem eles, não carregue)

- [ ] **"Antes de dados reais"** (`infra/production/README.md`) está feito, e o proprietário confirmou por escrito. O item que mais pesa: **banco novo e chaves de cifragem novas, guardadas fora do backup do banco**. Com as chaves atuais, quem abrir um backup noturno lê o CPF e o cartão SUS em claro. Também precisa estar feito:
  - MFA obrigatório: sem `MFA_SENSITIVE_ROLES=off` e com "Exigir MFA de todos os usuários";
  - `pg_hba.conf` restrito ao `saude_livre`;
  - `/api/v1/health` bloqueado para fora.
- [ ] A versão no ar já tem o comando e a migração `20261129100000_mig01_patient_legacy_refs`. Para conferir:
  ```bash
  docker exec -w /app/apps/api <container> ./node_modules/.bin/prisma migrate status
  docker exec -w /app/apps/api <container> ls dist/scripts/patients-import.js
  ```
- [ ] A **unidade** de onde veio o relatório e o **usuário** que responde pela carga estão definidos. O usuário precisa estar ativo e ter `patients.write` nessa unidade (Recepção, Gerente ou o administrador). Ele aparece na auditoria como autor dos cadastros.

## 1. Exportar o CSV (no computador de quem tem a planilha)

1. Abra a planilha numa pasta **fora** do iCloud.
2. Na aba "Pacientes", use **Arquivo → Salvar como → "CSV UTF-8 (delimitado por vírgulas)"**. A primeira linha precisa ter os nomes das colunas (`CLICODIGO`, `CLINOME`…).
3. Mande o arquivo direto para a VPS, sem passar por outro lugar:
   ```bash
   ssh root@<vps> 'install -d -m 700 /root/importacao'
   scp pacientes.csv root@<vps>:/root/importacao/pacientes.csv
   ```
4. Apague a cópia local do CSV. A planilha original fica com o proprietário.

## 2. Ids da unidade e da rede (na VPS)

```bash
docker exec pg18 psql -U postgres -d saude_livre -c "select tenant_id, id, code, name from units order by code"
```

Anote o `id` da unidade (`<unidade>`). Se o banco tiver mais de uma rede, anote também o `tenant_id` (`<rede>`) e acrescente `--tenant-id <rede>` aos comandos.

## 3. Backup antes

```bash
docker exec pg18 pg_dump -U postgres -Fc -d saude_livre > /root/pre-importacao-<data>.dump
chmod 600 /root/pre-importacao-<data>.dump
```

## 4. Copiar o arquivo para dentro do container

```bash
docker cp /root/importacao/pacientes.csv <container>:/tmp/pacientes.csv
docker exec <container> chmod 600 /tmp/pacientes.csv
```

## 5. Simulação (`--dry-run`): nada é gravado

```bash
docker exec -w /app/apps/api <container> node dist/scripts/patients-import.js \
  --file /tmp/pacientes.csv --unit-id <unidade> --actor-email <e-mail do responsável> \
  --review-file /tmp/revisao-simulacao.csv --dry-run
```

A saída tem só contagens:

- **cadastros novos**, com quantos são menores e quantos entram como "ainda sem CPF";
- **código ligado** a quem já existia pelo CPF;
- **CPF de outra pessoa** na rede;
- **fora da carga**, por motivo: adulto sem CPF, adulto com CPF inválido, sem CPF e sem nascimento, sem código e código repetido;
- **lista de revisão**, por motivo: óbito provável, situação do CPF na Receita, conferências do nome e do nascimento, menor com CPF inválido, adulto sem telefone e cartão SUS já cadastrado;
- **campos descartados** por estarem inválidos.

**Mande essas contagens ao proprietário, como texto, e espere o "pode carregar".** Ele decide se aceita deixar de fora os adultos sem CPF válido. Eles não entram, e a recepção pode cadastrá-los depois, com o documento em mãos.

## 6. Carga

```bash
docker exec -w /app/apps/api <container> node dist/scripts/patients-import.js \
  --file /tmp/pacientes.csv --unit-id <unidade> --actor-email <e-mail do responsável> \
  --review-file /tmp/revisao-carga.csv --yes
```

A saída mostra o id da execução e as contagens. Guarde o id: ele agrupa os eventos de auditoria da carga.

- **Se cair no meio** (queda, timeout), rode o mesmo comando de novo com outro `--review-file`. O que já entrou é pulado ("já importados") e só o que falta é criado.
- **Se algo der muito errado**, a volta é o dump do passo 3, com `pg_restore`, de acordo com o proprietário.

## 7. Apagar o arquivo e pegar a lista de revisão

```bash
docker exec <container> rm -f /tmp/pacientes.csv
shred -u /root/importacao/pacientes.csv
docker cp <container>:/tmp/revisao-carga.csv /root/importacao/revisao-carga.csv
docker exec <container> rm -f /tmp/revisao-carga.csv /tmp/revisao-simulacao.csv
```

A lista de revisão tem a linha da planilha, o código do SuaERPWeb, o id no CRM e os motivos. Não tem nome, CPF nem telefone. Entregue-a ao proprietário por um canal seguro e depois apague: `shred -u /root/importacao/revisao-carga.csv`. A recepção confere cada caso pelo código ou pelo id. Os óbitos prováveis se resolvem inativando o cadastro com a data do óbito, depois de conferir com o documento.

## 8. Conferência

```bash
docker exec pg18 psql -U postgres -d saude_livre -c "select count(*) from patient_legacy_refs where source = 'suaerpweb'"
docker exec pg18 psql -U postgres -d saude_livre -c "select count(*) from audit_events where action = 'patient.created' and changes->>'origin' = 'suaerpweb'"
```

- O primeiro número precisa ser "cadastros novos + código ligado".
- O segundo precisa ser "cadastros novos".
- Pela tela, abra dois ou três pacientes da unidade: nomes como "Maria da Silva" e o CPF mascarado. Confira também as pendências: "sem o sexo informado" e, nos menores, "menor sem responsável legal".
- Confira que `/root/importacao` ficou vazio.
