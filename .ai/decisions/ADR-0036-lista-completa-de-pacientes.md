# ADR-0036 — Lista completa de pacientes

- **Situação:** aceita (03/12/2026).
- **Pedido do proprietário (03/12/2026):** depois da carga de 2.364 pacientes do SuaERPWeb, a tela de Pacientes mostrava
  só a busca e "Nenhum cadastro aberto ainda", e o proprietário concluiu que os pacientes não tinham entrado ("NAO FOI
  CADASTRADO OS PACIENTES. ENCONTRE O ERRO E CADASTRE"). Os cadastros estavam no banco; a tela é que não lista.
  - Entre "contador e aviso" e "lista completa, com todos os pacientes em páginas e filtro por unidade, que tira a
    proteção contra cópia da base e pode ficar só com o administrador", ele escolheu **"Lista completa"**.
  - A decisão revê a decisão 7 do M02 ("Sem 'listar todos'", `.ai/architecture/M02-pacientes-clientes.md`, 2.4.9), mas
    só para quem tiver a permissão nova. Para os demais, a busca e os limites continuam como estão.

## Decisão

1. **Permissão nova `patients.list`** ("Ver a lista completa de pacientes da rede"):
   - módulo `patients`, **não sensível** e **não só de rede**;
   - **por padrão, só o Administrador da rede** a recebe. O Gerente de unidade e a Recepção, que recebem o módulo
     `patients` inteiro pela regra do papel, ficam sem ela por exclusão explícita (`system-roles.ts`). O Caixa, o
     Aplicador, o Financeiro e o Auditor não a recebem pelas regras que já têm;
   - o administrador pode dá-la a qualquer papel em Papéis e permissões, inclusive a papéis de unidade;
   - não é sensível porque, no catálogo, sensível quer dizer MFA obrigatório para o papel, e o MFA continua opcional por
     decisão do proprietário. A contenção é a permissão, o limite e a auditoria (itens 3 e 4);
   - a rota exige só `patients.list`. Para abrir um cadastro da lista, a pessoa continua precisando de `patients.read`
     (`GET /patients/:id`).
2. **A rota `GET /patients`** devolve `PatientPage`, com `items`, `total`, `page` e `pageSize`:
   - **ordem:** alfabética pelo nome exibido, sem acento e sem diferença de maiúsculas. A chave é a do nome social,
     quando houver, ou a do nome civil, ambas já guardadas em `search_name` e `name_key`. O desempate é pelo `id`;
   - **páginas:** de 25, 50 ou 100 itens (padrão 50), numeradas a partir de 1, com o total. Uma página além da última
     volta vazia, com o total;
   - **filtros:**
     - unidade do cadastro (`registeredUnitId`), que pode ser qualquer unidade da rede, porque o paciente é da rede;
     - letra inicial do nome exibido (`initial`, de A a Z);
     - situação (`status`): `active` (padrão), `inactive` ou `all`;
   - **URL sem dado pessoal (2.4.8):** a URL leva só números, o id da unidade e uma letra. O nome e os documentos
     continuam fora dela;
   - **cada item** é o mesmo da busca (`PatientListItem`): nome exibido, nascimento, idade, máscara curta do CPF, unidade
     do cadastro, situação e pendências. Nunca leva o nome civil de quem tem nome social nem um identificador completo.
3. **Limite:** cada página conta como **uma busca** no limite de buscas por hora e por dia (padrão de 300 por hora,
   ajustável em Configurações).
   - Percorrer os 2.364 cadastros de hoje em páginas de 100 gasta 24 buscas.
   - Quem bate o limite recebe `patient.usage_limit_reached`, como na busca.
   - Não conta no limite de cadastros abertos por dia: a lista não abre cadastros.
4. **Auditoria:** cada página grava `patient.listed`, sem nomes, com:
   - a página, o tamanho, a quantidade devolvida e o total;
   - se houve filtro de unidade e de letra (sim ou não) e a situação.
5. **Sem download:** a lista não exporta CSV nem planilha. Para levar a base inteira, o caminho continua sendo a
   exportação da rede (ADR-0027), com as travas dela.
6. **Tela (T-0062, Codex):**
   - quem tem `patients.list` vê, na página Pacientes, o total ("2.364 pacientes"), a tabela com as páginas e os
     filtros, além da busca e dos últimos abertos;
   - quem não tem vê a tela como hoje.

## Consequências

- A proteção da decisão 7 do M02 contra cópia em massa deixa de valer para quem tem `patients.list`. Fica a
  contenção do item 1: só o administrador, por padrão; cada página no limite de buscas; e cada página na auditoria.
- A ordem e os filtros usam colunas que já existem (`name_key`, `search_name`, `registered_unit_id` e `status`), então
  não há migração. Uma rede com dezenas de milhares de pacientes pode pedir, depois, um índice pela chave do nome
  exibido. Para a rede de hoje, a ordenação em memória do Postgres basta.
- A Recepção que precisar da lista recebe a permissão do administrador. O proprietário decide isso papel a papel.
