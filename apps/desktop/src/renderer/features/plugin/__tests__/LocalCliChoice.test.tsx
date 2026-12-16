// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LocalCliChoice } from '../LocalCliChoice';

vi.mock('@/lib/intranetEdition', () => ({ isRendererIntranetEdition: () => true }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('selects one of two installs with identical versions and restores automatic mode', async () => {
  const choices = ['npm', 'desktop'].map(source => ({ source, file: source + '/dsh.cmd', version: '1.0' }));
  const localCliChoice = vi.fn(async (_id: string, selected = '') => ({
    choices, selected, automatic: choices[0]!.file, binary: selected || choices[0]!.file,
  }));
  vi.stubGlobal('electronAPI', { maker: { localCliChoice } });
  render(<LocalCliChoice id="dsh-acp" />);
  const desktop = await screen.findByRole('radio', { name: /desktop/ });
  fireEvent.click(desktop);
  await waitFor(() => expect((desktop as HTMLInputElement).checked).toBe(true));
  expect(localCliChoice).toHaveBeenLastCalledWith('dsh-acp', 'desktop/dsh.cmd');
  fireEvent.click(screen.getByRole('radio', { name: /自动检测/ }));
  await waitFor(() => expect((desktop as HTMLInputElement).checked).toBe(false));
  expect(localCliChoice).toHaveBeenLastCalledWith('dsh-acp', '');
});

it('hides selection under enterprise control', async () => {
  const localCliChoice = vi.fn(async () => null);
  vi.stubGlobal('electronAPI', { maker: { localCliChoice } });
  const { container } = render(<LocalCliChoice id="opencode-acp" />);
  await waitFor(() => expect(localCliChoice).toHaveBeenCalled());
  expect(container.childElementCount).toBe(0);
});
