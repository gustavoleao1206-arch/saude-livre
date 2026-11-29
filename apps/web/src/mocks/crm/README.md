# CRM em memória — T-0034 / contratos 0.23.0

Dados sintéticos por tenant, somente em memória. A fachada do CRM é do Claude. Nenhum dado pessoal vai para URL, armazenamento do navegador ou console por estas operações.

`voidContact` exige `crm.contact` na unidade do registro; falta de alcance responde `resource.not_found`. O autor pode anular até 24 horas após o registro (inclusive o limite); fora desse prazo ou para outra pessoa, exige `crm.void` na unidade ou na rede. O motivo é validado pela lista fechada do contrato. A repetição devolve a anulação original, sem mudar seu carimbo.

A anulação preserva o contato no histórico com `voided`. O contato anulado não define o último contato nem o intervalo de 30 dias fora da lista. A revogação de autorização gravada com `opted_out` continua valendo mesmo após a anulação; não se restaura consentimento.

O relógio dos testes é `commerceMockControls.now`; `resetCrmStore` limpa os dados. Os testes em `tests/crm/record-deletion*.test.*` verificam prazo, autoria, permissões, lista fechada, retorno às listas e manutenção da revogação, além da tela usando a fachada.
