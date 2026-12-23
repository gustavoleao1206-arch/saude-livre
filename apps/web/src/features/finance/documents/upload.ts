// Referência: ADR-0064.
//
// O `fetch` do navegador não avisa quando o arquivo terminou de subir. Este faz o mesmo pedido por `XMLHttpRequest`, só para
// a tela separar "Enviando" de "Lendo". Mesma origem, mesmos cabeçalhos e cookies que o cliente da API já montou.
export function uploadFetch(onSent: () => void): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const body = await request.arrayBuffer();
    return new Promise<Response>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(request.method, request.url);
      xhr.responseType = "arraybuffer";
      request.headers.forEach((value, name) => xhr.setRequestHeader(name, value));
      xhr.upload.addEventListener("load", onSent);
      const abort = () => xhr.abort();
      request.signal.addEventListener("abort", abort);
      const finish = (done: () => void) => () => {
        request.signal.removeEventListener("abort", abort);
        done();
      };
      xhr.addEventListener(
        "load",
        finish(() => {
          const headers = new Headers();
          for (const line of xhr.getAllResponseHeaders().trim().split(/\r?\n/)) {
            const colon = line.indexOf(":");
            if (colon > 0) headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
          }
          const empty = [204, 205, 304].includes(xhr.status);
          resolve(
            new Response(empty ? null : (xhr.response as ArrayBuffer), {
              status: xhr.status,
              statusText: xhr.statusText,
              headers,
            }),
          );
        }),
      );
      xhr.addEventListener(
        "error",
        finish(() => reject(new TypeError("Falha de rede"))),
      );
      xhr.addEventListener(
        "abort",
        finish(() => reject(new DOMException("Interrompido", "AbortError"))),
      );
      xhr.send(body);
    });
  };
}
