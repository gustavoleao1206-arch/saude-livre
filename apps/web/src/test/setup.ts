import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

// Na CI os testes do web rodam junto com os da API: com o padrão de 1 s, `findBy*` e `waitFor`
// desistiam de telas que só estavam lentas (falsos negativos em fluxos longos). A espera termina
// assim que o elemento aparece; o limite só pesa quando o teste vai falhar de qualquer jeito.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
});
