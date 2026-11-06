import { beforeAll, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installBrowserMocks } from '../../../tests/browser-mocks';
import { DatePicker } from './date-picker';
beforeAll(installBrowserMocks);
it('exibe calendário e rótulos de navegação em português', async () => {
  const user = userEvent.setup();
  render(<DatePicker value={new Date(2026, 10, 6)} onChange={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Escolher data' }));
  expect(screen.getByRole('button', { name: 'Ir para o próximo mês' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Ir para o mês anterior' })).toBeVisible();
});
