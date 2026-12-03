/**
 * A recusa de um comando da plataforma (a mensagem vai para o terminal, e nada foi gravado além do que ela diz). Fica
 * num módulo próprio, sem dependências, para o `deploy-gate` do `start.sh` não carregar as operações da plataforma.
 */
export class PlatformRefusedError extends Error {
  override readonly name: string = 'PlatformRefusedError';
}
