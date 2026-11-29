/**
 * Triagem pré-vacinal inicial (M08, D2): **a validar pelo responsável técnico** antes do uso real.
 * Vira a versão 1 da rede na primeira consulta; mudanças entram como uma versão nova (só inclusão).
 * `blocking`: a resposta de risco impede aplicar; senão, pede confirmação com motivo.
 */
export const DEFAULT_SCREENING_QUESTIONS: readonly { text: string; riskAnswer: 'yes' | 'no'; blocking: boolean }[] = [
  { text: 'Está com febre ou com alguma doença aguda hoje?', riskAnswer: 'yes', blocking: false },
  {
    text: 'Já teve reação alérgica grave (anafilaxia) a alguma vacina ou a um componente desta vacina?',
    riskAnswer: 'yes',
    blocking: true,
  },
  { text: 'Está grávida, pode estar grávida ou está amamentando?', riskAnswer: 'yes', blocking: false },
  {
    text: 'Tem imunodeficiência ou usa remédio que baixa a imunidade (corticoide em dose alta, quimioterapia, imunobiológico)?',
    riskAnswer: 'yes',
    blocking: false,
  },
  { text: 'Recebeu alguma vacina nas últimas 4 semanas?', riskAnswer: 'yes', blocking: false },
  { text: 'Teve reação forte numa dose anterior desta vacina?', riskAnswer: 'yes', blocking: false },
  {
    text: 'Recebeu sangue, plasma ou imunoglobulina nos últimos 11 meses?',
    riskAnswer: 'yes',
    blocking: false,
  },
];
