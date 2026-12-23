import { describe, expect, it } from 'vitest';
import { normalizePersonName } from '@sl/contracts';
import {
  AMBIGUOUS_FIRST_NAMES,
  FEMALE_FIRST_NAMES,
  firstNameOf,
  MALE_FIRST_NAMES,
  sexFromFirstName,
} from '../../src/modules/patients/first-name-sex.js';

/** O dicionário de primeiros nomes do ADR-0069: só nome inequívoco responde; na dúvida, `null`. */
describe('sexo pelo primeiro nome (ADR-0069)', () => {
  it('toma a primeira palavra do nome civil normalizado', () => {
    expect(firstNameOf('Maria José da Silva')).toBe('maria');
    expect(firstNameOf('José Maria da Silva')).toBe('jose');
    expect(firstNameOf('  ANA   LÚCIA  ')).toBe('ana');
    expect(firstNameOf("D'Ávila Santos")).toBe('davila');
  });

  it('acerta o feminino, com e sem acento e em qualquer caixa', () => {
    for (const nome of ['Maria Madalena Cavalcante', 'MARIA DAS GRAÇAS', 'Cecília Ferreira', 'Heloísa Lima']) {
      expect(sexFromFirstName(nome)).toBe('female');
    }
  });

  it('acerta o masculino', () => {
    for (const nome of ['João Pedro Souza', 'JOSÉ CARLOS', 'Otávio Augusto', 'Thiago Leão Amorim']) {
      expect(sexFromFirstName(nome)).toBe('male');
    }
  });

  it('não cai na regra de terminação: nome masculino terminado em A continua masculino', () => {
    for (const nome of ['Lucas Andrade', 'Elias Barbosa', 'Jonas Ferreira', 'Tobias Rocha', 'Isaías Costa']) {
      expect(sexFromFirstName(nome)).toBe('male');
    }
  });

  it('o nome composto vale pela primeira palavra', () => {
    expect(sexFromFirstName('Maria José dos Santos')).toBe('female');
    expect(sexFromFirstName('José Maria dos Santos')).toBe('male');
    expect(sexFromFirstName('Ana Carlos Pereira')).toBe('female');
  });

  it('não responde por nome ambíguo nem por nome fora do dicionário', () => {
    for (const nome of ['Ariel Nogueira', 'Darci Pereira', 'Noah Vieira', 'Irani Alves', 'Tiê Barbosa']) {
      expect(sexFromFirstName(nome)).toBeNull();
    }
    expect(sexFromFirstName('Xpto Inventado da Silva')).toBeNull();
    expect(sexFromFirstName('   ')).toBeNull();
  });

  it('os nomes ambíguos ficam fora das duas listas', () => {
    for (const ambiguo of AMBIGUOUS_FIRST_NAMES) expect(sexFromFirstName(ambiguo)).toBeNull();
  });

  it('nenhum nome está em duas listas, e todos estão normalizados', () => {
    const all = [...AMBIGUOUS_FIRST_NAMES, ...FEMALE_FIRST_NAMES, ...MALE_FIRST_NAMES];
    expect(new Set(all).size).toBe(all.length);
    for (const name of all) expect(normalizePersonName(name)).toBe(name);
  });

  it('nunca devolve "não informado": essa opção é escolha de quem cadastra (ADR-0048)', () => {
    for (const nome of ['Ana Clara', 'João Vitor', 'Ariel Souza']) {
      expect(sexFromFirstName(nome)).not.toBe('not_informed');
    }
  });
});
