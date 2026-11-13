import { ProblemException } from '../errors/problem.exception.js';

/**
 * Trava otimista (`version`): a alteração só vale sobre a versão lida pela tela. Use depois de travar a
 * linha (`FOR NO KEY UPDATE`), para a comparação valer até o fim da transação.
 */
export function assertVersion(row: { version: number }, version: number): void {
  if (row.version !== version) {
    throw new ProblemException('resource.version_conflict', {
      errors: [
        { path: 'version', message: 'Este cadastro foi alterado por outra pessoa. Recarregue antes de salvar.' },
      ],
    });
  }
}
