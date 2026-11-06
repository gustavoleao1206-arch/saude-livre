import { baseConfig } from '@sl/config/eslint';

export default baseConfig({
  tsconfigRootDir: import.meta.dirname,
  ignores: ['src/generated/**', 'openapi/**'],
});
