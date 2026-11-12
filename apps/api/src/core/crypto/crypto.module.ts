import { Global, Module } from '@nestjs/common';
import { BlindIndex, PiiCipher } from './pii.js';
import { SecretBox } from './secret-box.js';

/** Cifragem de segredos (TOTP) e de identificadores pessoais (ADR-0009), com o índice cego. */
@Global()
@Module({
  providers: [SecretBox, PiiCipher, BlindIndex],
  exports: [SecretBox, PiiCipher, BlindIndex],
})
export class CryptoModule {}
