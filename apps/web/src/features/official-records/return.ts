const PATH = "/aplicacoes/envios";
export const FROM_SENDS = "envio";
/**
 * A pessoa sai para corrigir um cadastro e volta com os mesmos filtros e a mesma dose aberta. O endereço da lista não tem
 * nome nem documento; fica só na memória da página, e quem recarrega volta à lista inteira.
 */
let place = "";
export const rememberSends = () => {
  place = window.location.search;
};
export const sendsHref = () => `${PATH}${place}`;
