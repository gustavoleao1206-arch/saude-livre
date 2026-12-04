import { z } from 'zod';

/**
 * Mensagens de validação em português.
 *
 * Importar `@sl/contracts` já configura o Zod (API e web usam a mesma instância do Zod,
 * resolvida pelo pnpm). Por isso as mensagens padrão saem em pt-BR também nos esquemas
 * da própria API e do web. Mensagens declaradas nos esquemas (`'CNPJ inválido'` etc.)
 * continuam valendo, porque têm precedência sobre a configuração global.
 *
 * Sobre o locale `pt-BR` do Zod, os casos mais comuns em formulários ganham uma mensagem
 * voltada ao usuário final (campo obrigatório, tamanho, opção de lista).
 */
const ptBR = z.locales.ptBR().localeError;

const contractsLocaleError: z.core.$ZodErrorMap = (issue) => {
  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined || issue.input === null) return 'Campo obrigatório';
      break;
    case 'too_small': {
      const min = Number(issue.minimum);
      if (issue.origin === 'string') return min <= 1 ? 'Campo obrigatório' : `Informe ao menos ${min} caracteres`;
      if (issue.origin === 'array') return min <= 1 ? 'Selecione ao menos um item' : `Selecione ao menos ${min} itens`;
      if (issue.origin === 'number') return `Informe um valor maior ou igual a ${min}`;
      break;
    }
    case 'too_big': {
      const max = Number(issue.maximum);
      if (issue.origin === 'string') return `Use no máximo ${max} caracteres`;
      if (issue.origin === 'array') return `Selecione no máximo ${max} itens`;
      if (issue.origin === 'number') return `Informe um valor menor ou igual a ${max}`;
      break;
    }
    case 'invalid_value':
      return 'Selecione uma opção válida';
    case 'invalid_format':
      if (issue.format === 'uuid') return 'Selecione um item válido';
      if (issue.format === 'datetime') return 'Data e hora inválidas';
      break;
    default:
      break;
  }
  return ptBR?.(issue);
};

/**
 * Idempotente. Já é chamada ao importar o pacote; exportada para testes e scripts.
 * No navegador, sem a compilação de validadores (`jitless`): ela testa o `eval` (`Function("")`), que a CSP do web
 * recusa, e o Firefox registra cada recusa como erro no console.
 */
export function configureContractsLocale(): void {
  const inBrowser = typeof (globalThis as { document?: unknown }).document !== 'undefined';
  z.config({ localeError: contractsLocaleError, ...(inBrowser ? { jitless: true } : {}) });
}

configureContractsLocale();

export const CONTRACTS_LOCALE = 'pt-BR';
