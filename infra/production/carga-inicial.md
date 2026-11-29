# Roteiro — carga inicial da rede real na produção (ccasaude.com)

Este roteiro é para quem tem acesso à VPS (Thiago ou Gustavo). Ele deixa a produção com a rede real:

- a CCA, com as duas unidades;
- o catálogo de vacinas;
- os 4 fornecedores;
- os pacientes do SuaERPWeb;
- o MFA obrigatório.

Faça os passos na ordem, um de cada vez, e anote a saída de cada um, sem dados pessoais.

Nos comandos, `<container>` é o container da aplicação no Coolify (`docker ps`), e `<data>` é a data do dia (`AAAA-MM-DD`).

## 0. Antes de começar (sem isto, não siga)

- [ ] **"Antes de dados reais"** (`infra/production/README.md`) está feito, e o proprietário confirmou por escrito. O item que mais pesa: **banco novo e chaves de cifragem novas, guardadas fora do backup do banco**. Com as chaves atuais, quem abrir um backup noturno lê o CPF e o cartão SUS em claro. Se o banco atual tiver os dados da homologação, ele não serve para os dados reais.
- [ ] A versão no ar é a do `main` com o importador de pacientes (migração `20261129100000_mig01_patient_legacy_refs`):
  ```bash
  docker exec -w /app/apps/api <container> ./node_modules/.bin/prisma migrate status
  ```
- [ ] Os dados que não ficam neste repositório estão em mãos, combinados com o proprietário:
  - o e-mail e o nome do administrador da rede;
  - os endereços das duas unidades;
  - os dados e os contatos dos 4 fornecedores;
  - a unidade de onde veio o relatório de pacientes.

## a. Backup antes

```bash
docker exec pg18 pg_dump -U postgres -Fc -d saude_livre > /root/pre-carga-inicial-<data>.dump
chmod 600 /root/pre-carga-inicial-<data>.dump
```

## b. Rede, CNPJ, primeira unidade e administrador (só se a produção ainda não tiver a rede)

```bash
docker exec pg18 psql -U postgres -d saude_livre -Atc "select count(*) from tenants"
```

Se der `0`, crie a rede. O comando recusa rodar se já existir uma.

```bash
docker exec -it -w /app/apps/api <container> ./node_modules/.bin/tsx src/scripts/admin-bootstrap.ts \
  --tenant-name "SAUDE LIVRE-ALAGOAS" \
  --cnpj 62268981000100 \
  --corporate-name "CCA SERVICOS DE SAUDE LTDA" \
  --unit-name "Saúde Livre Serraria" --unit-code MCZ-01 \
  --unit-city Maceió --unit-uf AL --unit-timezone America/Maceio \
  --admin-name "<nome do administrador>" --admin-email "<e-mail do administrador>"
```

- **O CNES fica em branco:** a Serraria ainda não tem.
- **A senha provisória aparece uma única vez na tela.** Ela vale 72 h e não vai para log. Entregue-a ao administrador pessoalmente ou por um canal seguro.
- **No primeiro acesso**, o administrador troca a senha e cadastra o MFA.

## c. Catálogo de vacinas (SBIm 2026/2027)

```bash
docker exec -it -w /app/apps/api <container> ./node_modules/.bin/tsx src/scripts/catalog-import-vaccines.ts --dry-run
docker exec -it -w /app/apps/api <container> ./node_modules/.bin/tsx src/scripts/catalog-import-vaccines.ts --yes
```

O comando não duplica: as vacinas que já existem ficam como estão.

## d. A segunda unidade e os endereços (pela tela, com o administrador)

Pela tela, o cadastro passa pelo serviço, com as validações e a auditoria, e nada fica em arquivo.

1. Entre como administrador em `https://ccasaude.com` e vá a **Administração → Unidades**.
2. **Saúde Livre Serraria (MCZ-01):** edite e preencha o endereço (CEP, logradouro, número, complemento e bairro).
3. **Nova unidade:**
   - nome Saúde Livre Ponta Verde e código MCZ-02;
   - o mesmo CNPJ, da CCA SERVICOS DE SAUDE LTDA;
   - Maceió/AL e fuso America/Maceio;
   - o endereço;
   - CNES em branco por enquanto: o 2941090 ainda é o da unidade anterior, e o proprietário confirma antes.
4. Confira as duas na lista, ativas.

## e. Os 4 fornecedores (pela tela)

Vá a **Fornecedores → Novo fornecedor**, uma vez para cada um: CNPJ, razão social e o contato comercial do representante.

- Os dados vêm direto do proprietário para a tela. Não passam por planilha no servidor, e-mail ou repositório.
- O CNPJ é conferido na hora.
- O cadastro fica na auditoria, com quem fez.

## f. Pacientes do SuaERPWeb (2.370, com simulação antes)

Siga **`infra/production/importar-pacientes.md`**:

- cópia temporária do CSV para o servidor;
- `--dry-run`, com as contagens para o proprietário decidir;
- a carga;
- apagar o arquivo;
- a conferência.

O `--unit-id` é o da unidade de onde veio o relatório:

```bash
docker exec pg18 psql -U postgres -d saude_livre -c "select id, code, name from units order by code"
```

O `--actor-email` é o do administrador. Ele já tem `patients.write` na rede toda.

## g. MFA obrigatório para todos

1. No Coolify, **tire `MFA_SENSITIVE_ROLES=off`** e faça um novo deploy.
2. Pela tela: **Configurações → Segurança → "Exigir MFA de todos os usuários"** e confirme. A partir daí, quem entrar sem MFA cadastrado é levado a cadastrar.

## Conferência final

```bash
docker exec pg18 psql -U postgres -d saude_livre -Atc "select code, name, status from units order by code"
docker exec pg18 psql -U postgres -d saude_livre -Atc "select count(*) from vaccines"
docker exec pg18 psql -U postgres -d saude_livre -Atc "select count(*) from suppliers"
docker exec pg18 psql -U postgres -d saude_livre -Atc "select count(*) from patient_legacy_refs"
```

Os resultados esperados:

- duas unidades ativas, MCZ-01 e MCZ-02;
- as vacinas do catálogo;
- 4 fornecedores;
- os códigos de pacientes, que precisam somar "cadastros novos + código ligado" da carga.

Depois, entre como administrador: o MFA é pedido, e "Meu perfil → Sessões ativas" mostra o IP de quem acessou.

Se algo der errado, volte com o dump do passo **a** (`pg_restore`), de acordo com o proprietário.
