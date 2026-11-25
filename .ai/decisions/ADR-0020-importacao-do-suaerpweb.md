# ADR-0020 — Importação do SuaERPWeb por comando de terminal, pelo mesmo código da API

- **Status:** proposto (25/11/2026), junto com as fases A–C do MIG-01.
- **Contexto do pedido:** o proprietário quer levar a base de pacientes do SuaERPWeb para o CRM e autorizou começar pelo importador ("Importador", 25/11). A base real só entra depois da produção e dos requisitos da LGPD (`ROADMAP.md`).
- **Documento:** `.ai/architecture/MIG-01-importacao-pacientes.md`.

## Contexto

- O M02 previu a importação do marco ★ com regras próprias para dados incompletos (2.4.2): o banco só guarda as restrições que nunca podem ser violadas, e o resto vira pendência.
- O ADR-0009 exige que nenhum identificador entre no banco por fora do código de cifragem da API.
- A importação é rara: uma vez por unidade, na virada, e algumas repetições no ensaio.
- O relatório do SuaERPWeb é uma planilha, e o Excel apaga os zeros à esquerda do CPF e pode gravar números longos em notação científica.

## Decisão

1. **Comando de terminal, sem rota na API.** `patients:import-suaerpweb`, no padrão do `catalog:import-vaccines`: `DATABASE_MIGRATION_URL`, `runInTenantTransaction`, `--dry-run` implícito, `--apply` com confirmação e `--yes` fora de um terminal. Só quem opera o servidor roda o comando.
2. **Mesmo código de gravação da API.** Cifragem e índice cego por `PatientStore.identifierColumns` (`PiiCipher`, `BlindIndex`), nomes por `nameColumns`, travas por `PatientStore.lock`, e os mesmos eventos de auditoria do cadastro pela tela, sem ator e com `changes.origin = 'import:suaerpweb'`. O comando recusa rodar sem as chaves.
3. **Referências legadas em tabela própria.** `patient_legacy_refs`, só inserção, única por rede, origem, unidade e código. Torna a importação idempotente e prepara a importação do histórico de vacinas.
4. **CSV com leitor próprio, sem dependência nova.** RFC 4180, separador `;` ou `,`, UTF-8 com ou sem BOM, ou Windows-1252 (`TextDecoder`). Zeros do CPF completados com conferência dos dígitos. Notação científica em CPF ou telefone recusa o arquivo, com a instrução de correção.
5. **Uma transação por família.** A mãe e os filhos, ou a pessoa avulsa. Uma falha não desfaz o resto, e a nova execução retoma pelos códigos já gravados.
6. **Nada presumido.** Nenhum consentimento é criado, nenhum dado de terceiros é lido, e nem o sexo nem o WhatsApp são deduzidos.
7. **Saídas sem dado pessoal.** A tela mostra só totais. O relatório traz código do SuaERPWeb, situação, id no CRM e códigos de aviso, com permissão 0600. O arquivo de entrada nunca é copiado, e um caminho dentro do repositório é recusado.

## Consequências

- Não há tela nem tarefa do Codex. A operação depende de alguém com acesso ao servidor e às chaves.
- Responsáveis criados sem data de nascimento passam a ter a pendência `birth_date_missing` (mudança no `pendingIssuesOf`, sem mudar os contratos).
- As próximas importações do marco ★ (histórico de vacinas, vendas e pacotes) seguem o mesmo padrão e acham as pessoas por `patient_legacy_refs`.

## Alternativas descartadas

- **Rota na API com envio de arquivo e tela:** mais superfície de ataque, com upload de dado de saúde pela internet, e trabalho do Codex para uma operação rara.
- **Ler XLSX com biblioteca:** as bibliotecas maduras trazem muitas dependências transitivas, e o pacote `xlsx` do npm está desatualizado. O CSV resolve com o Excel que a rede já usa.
- **Gravar por SQL direto:** viola o ADR-0009 e duplica a cifragem.
- **Unificar duplicados sem CPF automaticamente:** risco de juntar pessoas diferentes; a recepção decide pelo relatório (D7).
