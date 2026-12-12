import { describe, expect, it } from 'vitest';
import {
  STOCK_ASSISTANT_CATALOG,
  STOCK_ASSISTANT_QUESTIONS,
  STOCK_INSIGHT_FORECAST_METHOD,
  StockAssistantQuestionSchema,
  StockInsightsQuerySchema,
} from './stock-insights.js';

describe('gráficos e assistente do estoque (ADR-0045, etapa 5)', () => {
  it('a consulta dos gráficos usa 12 meses por padrão e só aceita 6, 12 ou 24', () => {
    expect(StockInsightsQuerySchema.parse({})).toEqual({ months: '12' });
    expect(StockInsightsQuerySchema.safeParse({ months: '7' }).success).toBe(false);
  });
  it('a previsão se apresenta como estimativa, com a janela e o método', () => {
    expect(STOCK_INSIGHT_FORECAST_METHOD).toMatch(/^Estimativa, não número certo\./);
    expect(STOCK_INSIGHT_FORECAST_METHOD).toContain('90 dias');
    expect(STOCK_INSIGHT_FORECAST_METHOD).toContain('30 dias');
  });
  it('a lista fechada: 14 perguntas, cada uma com a fonte e a tela de origem; nada fora da lista', () => {
    expect(STOCK_ASSISTANT_QUESTIONS).toHaveLength(14);
    for (const q of STOCK_ASSISTANT_QUESTIONS) {
      const def = STOCK_ASSISTANT_CATALOG[q];
      expect(def.label).toMatch(/\?$/);
      expect(def.source.length).toBeGreaterThan(5);
      expect(def.href).toMatch(/^\/(estoque|compras)/);
    }
    expect(StockAssistantQuestionSchema.safeParse('quanto vou lucrar amanhã?').success).toBe(false);
    expect(STOCK_ASSISTANT_QUESTIONS.filter((q) => STOCK_ASSISTANT_CATALOG[q].costs)).toEqual([
      'stock_investment',
      'top_margin',
      'expiry_loss_30d',
      'cheapest_supplier',
      'cost_increase',
      'price_review',
    ]);
  });
});
