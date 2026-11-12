import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * `false` no HTML do servidor e durante a hidratação; `true` depois que o React assumiu a página.
 * Formulários de credencial só habilitam o envio com `true`: antes disso o envio seria o nativo do
 * navegador, sem o JavaScript da tela (ver src/lib/security/credential-forms.ts).
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
