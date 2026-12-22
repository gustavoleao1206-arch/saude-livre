/*
 * ADR-0065 (0.87.0): o Termo de Adesão ao Pacote de Vacinação do proprietário (Minuta, versão 6), palavra por palavra.
 * A única diferença é a razão social da cláusula 1, que vira o campo `{{razao_social}}` resolvido pelo cadastro do CNPJ.
 * O texto entra como rascunho em /pacotes/termo, e só o administrador publica. Mudar qualquer palavra aqui muda o que
 * ele recebe: o teste `package-term-model.test.ts` guarda o resumo criptográfico do texto.
 */

/** As nove cláusulas, na ordem. O primeiro item de cada uma é o título. */
export const PACKAGE_TERM_MODEL_CLAUSES: readonly (readonly string[])[] = [
  [
    '1. Pacote, preço e reajuste',
    'A {{razao_social}} (Clínica) aplicará as vacinas previstas no resumo da contratação. O contratante, o pagador e o beneficiário podem ser pessoas diferentes.',
    'Antes do aceite, a Clínica apresentará o resumo, que integra este termo e identifica as partes, o pagador, o beneficiário, a unidade, seu CNPJ e contato. O resumo indica o responsável pelo pagamento, as vacinas, quantidades, preços por dose, total, forma de pagamento, valores e vencimentos das parcelas, locais e datas de início e término.',
    'Vale o preço contratado por dose, com a aplicação incluída, ressalvado o reajuste anual previsto nesta cláusula. Itens adicionais exigem orçamento e autorização prévia.',
    'REAJUSTE ANUAL. Nos pacotes com prazo original superior a 12 meses, a cada aniversário anterior ao vencimento, comparam-se os custos líquidos por dose nas últimas notas fiscais de compra da unidade disponíveis nessa data e 12 meses antes, para a mesma vacina, fabricante e apresentação.',
    'Por dose pendente, o contratante pagará o aumento comprovado em reais multiplicado pela fração do preço da dose ainda a vencer. A Clínica apresentará os comprovantes e o cálculo antes da cobrança. Sem comprovação, não haverá reajuste. Excluem-se doses aplicadas, quitadas ou adiadas nos termos da cláusula 5.',
  ],
  [
    '2. Onde e até quando usar',
    'USO PESSOAL. As doses destinam-se ao beneficiário nas unidades do resumo. O uso em outra unidade depende de confirmação da Clínica, respeitada a oferta.',
    'PRAZO DE USO. Cada pacote tem prazo próprio, contado da confirmação da venda. A data final é obrigatória e deve constar do resumo antes do aceite, respeitados a idade do beneficiário e os intervalos entre as doses.',
    'Agende ou remarque com a unidade. Só a aplicação efetiva consome a dose. Faltas e reservas não reduzem o saldo.',
  ],
  [
    '3. Antes de cada aplicação',
    'Apresente documento de identificação, caderneta de vacinação, se disponível, e prescrição médica, quando exigida. Informe à equipe as doses recebidas em outros serviços, alergias, reações anteriores e condições de saúde relevantes.',
    'Antes de cada dose, um profissional habilitado verificará a indicação e explicará o procedimento, os benefícios, os riscos e as contraindicações. A adesão ao pacote não substitui o consentimento do beneficiário ou de seu representante legal para a vacinação. O pagamento por terceiro não lhe confere poderes de representação.',
  ],
  [
    '4. Segurança e registro',
    'O beneficiário ou seu representante pode acompanhar a retirada da vacina da refrigeração e conferir o nome e a validade. A equipe orientará sobre os cuidados e como agir em caso de reação.',
    'A Clínica registrará a aplicação no prontuário e nos sistemas oficiais e entregará comprovante com os dados do beneficiário, da unidade e do vacinador, vacina, fabricante, lote, dose, data e, quando aplicável, a data da próxima dose.',
  ],
  [
    '5. Adiamento ou falta de vacina',
    'Em caso de atraso da Clínica, falta de vacina ou impedimento clínico temporário, as partes combinarão nova data, com prorrogação do prazo pelo tempo necessário, sem custo. Se a dose perder a indicação, o contratante poderá cancelá-la conforme a cláusula 6.',
    'Em caso de falta de vacina, a Clínica avisará o contratante e informará as alternativas. A troca de vacina ou marca exige avaliação técnica e concordância prévia do beneficiário ou de seu representante legal.',
    'Se a Clínica descumprir a oferta, o consumidor pode exigir seu cumprimento, aceitar serviço equivalente ou rescindir o contrato com devolução atualizada do valor antecipado, sem prejuízo de perdas e danos (art. 35 do Código de Defesa do Consumidor).',
  ],
  [
    '6. Cancelamento, vencimento e diferença de preço',
    'O contratante pode cancelar doses pendentes pelo canal da unidade. Ao fim do prazo, incluída eventual prorrogação, cessam os agendamentos, sem perda automática do valor pago.',
    'A Clínica descontará do total devido, sem multa, o valor das doses canceladas ou vencidas, preservando o desconto do pacote e revertendo eventuais reajustes dessas doses. Apresentará o cálculo, ajustará as parcelas pendentes e devolverá o valor pago a mais.',
    'NOVA CONTRATAÇÃO APÓS O VENCIMENTO. O contratante pode optar por usar o saldo a receber em nova contratação. Antes do aceite, a Clínica informará o preço vigente por dose, o crédito e a diferença. Se a vacina tiver aumentado de preço, o contratante pagará a diferença entre o novo valor e o crédito utilizado. Não há renovação automática.',
  ],
  [
    '7. Direito de arrependimento',
    'Nas contratações fora do estabelecimento, inclusive por telefone, internet ou WhatsApp, o consumidor pode desistir em 7 dias, contados da assinatura ou do recebimento do serviço, conforme o caso (art. 49 do CDC). O pedido pode ser feito pelo mesmo canal da compra. A Clínica confirmará de imediato o pedido e restituirá, no mesmo ato, todos os valores pagos, com atualização monetária e sem as deduções da cláusula 6.',
  ],
  [
    '8. Privacidade e aceite',
    'A Clínica trata os dados pessoais para a contratação, a assistência à saúde e os registros obrigatórios, com sigilo e atenção ao melhor interesse de crianças e adolescentes (LGPD). O titular ou seu representante legal pode pedir acesso e correção à unidade. O pagamento não dá acesso ao prontuário de terceiros.',
    'Ao assinar, confirmo que pude ler o resumo e as nove cláusulas, esclarecer dúvidas e corrigir os dados. A Clínica entregará cópia do termo e do resumo. Versões posteriores não alteram esta contratação.',
  ],
  [
    '9. Título executivo extrajudicial',
    'O contratante se obriga a pagar os valores nas datas indicadas no resumo, salvo se outra pessoa nele identificada assumir expressamente essa obrigação e assinar como responsável financeiro. O simples pagamento por terceiro não o torna devedor.',
    'Este termo e o resumo da contratação formam um único instrumento, que a Clínica, o contratante e o responsável financeiro, quando houver, assinarão eletronicamente. A assinatura do devedor é indispensável. Ficam dispensadas as assinaturas de testemunhas quando o provedor de assinatura conferir a integridade do instrumento, conforme o art. 784, § 4º, do Código de Processo Civil.',
    'Atendidos esses requisitos, o instrumento constitui título executivo extrajudicial quanto às obrigações certas, líquidas e exigíveis, nos termos dos arts. 783 e 784, III e § 4º, do Código de Processo Civil.',
    'Em caso de inadimplemento, a execução limita-se ao saldo vencido e não pago, deduzidos os pagamentos e créditos devidos. O credor apresentará demonstrativo atualizado do débito, os comprovantes de eventual reajuste e, quando o pagamento depender de sua contraprestação, prova de que a cumpriu.',
  ],
];

/** O corpo oferecido em "Usar o modelo oficial". */
export const PACKAGE_TERM_MODEL_BODY = PACKAGE_TERM_MODEL_CLAUSES.map((c) => c.join('\n')).join('\n\n');

/** Textos fixos do modelo fora das cláusulas: só acompanham o corpo oficial. */
export const PACKAGE_TERM_MODEL_TEXTS = {
  title: 'TERMO DE ADESÃO AO PACOTE DE VACINAÇÃO',
  summaryNote:
    'Este resumo integra as nove cláusulas do termo. A assinatura será eletrônica. A autorização para vacinar será tratada em cada atendimento.',
  priceNote: 'Valores por dose já incluem o desconto do pacote.',
  signaturesNote:
    'As partes assinarão o resumo e as nove cláusulas em um único documento. O provedor registrará a data e a hora das assinaturas e verificará a integridade do documento.',
  financialNote:
    'O responsável financeiro assina quando assume a dívida em lugar do contratante. Ao assinar, obriga-se a pagar os valores nas datas indicadas no resumo.',
  copyNote:
    'A Clínica entregará ao contratante o documento assinado eletronicamente e o comprovante emitido pelo provedor. A via impressa serve para consulta.',
} as const;

const flat = (text: string): string => text.normalize('NFC').replace(/\s+/g, ' ').trim();
const MODEL = flat(PACKAGE_TERM_MODEL_BODY);

/** O corpo publicado é o do modelo, sem mudança de palavra (espaços e quebras não contam). */
export const isPackageTermModel = (body: string): boolean => flat(body) === MODEL;
