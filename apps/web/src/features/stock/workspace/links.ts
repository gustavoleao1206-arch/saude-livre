export const stockLinks = [
  {
    label: "Visão",
    links: [
      ["", "Visão geral"],
      ["/alertas", "Alertas"],
      ["/atual", "Estoque atual"],
      ["/lotes", "Lotes e vencimentos"],
      ["/insumos", "Insumos"],
    ],
  },
  {
    label: "Entradas e saídas",
    links: [
      ["/recebimentos", "Recebimentos"],
      ["/saidas", "Saídas"],
      ["/transferencias", "Transferências"],
      ["/saldo-inicial", "Saldo inicial"],
    ],
  },
  {
    label: "Controle",
    links: [
      ["/reservas", "Reservas"],
      ["/aprovacoes", "Aprovações"],
      ["/cadastro-pendente", "Cadastro pendente"],
      ["/bloqueios", "Bloqueios"],
      ["/recolhimentos", "Recolhimentos"],
      ["/perdas", "Perdas"],
      ["/descartes", "Descartes"],
      ["/inventarios", "Inventários"],
      ["/cadeia-de-frio", "Cadeia de frio"],
      ["/historico", "Histórico"],
    ],
  },
  {
    label: "Resultados",
    links: [
      ["/graficos", "Gráficos"],
      ["/assistente", "Assistente"],
      ["/custo-medio", "Custo médio"],
      ["/rentabilidade", "Rentabilidade"],
      ["/curva-abc", "Curva ABC"],
      ["/margens", "Margens e tributos"],
      ["/relatorios-programados", "Relatórios programados"],
    ],
  },
  {
    label: "Configurações",
    links: [
      ["/minimos", "Mínimo, ideal e máximo"],
      ["/codigos-do-fornecedor", "Códigos do fornecedor"],
      ["/alertas/regras", "Regras dos alertas"],
      ["/rotinas", "Rotinas automáticas"],
    ],
  },
] as const;
