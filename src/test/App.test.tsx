import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import App from '../App';

describe('App', () => {
  it('renders the workstation shell in standby', () => {
    render(<App />);

    expect(screen.getByRole('heading', { name: 'CRTify' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/STANDBY/);
    expect(screen.getByRole('button', { name: /Undo/ }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: /Redo/ }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Reset all' })).toBeTruthy();
    expect(screen.getByText('01 / INPUT BAY')).toBeTruthy();
    expect(screen.getByText('CRT-09 VISUAL MONITOR')).toBeTruthy();
    expect(screen.getByText('03 / SIGNAL PROCESSOR')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit A' })).toBeNull();
  });

  it('opens the A/B compare controls from the main shell', () => {
    render(<App />);

    fireEvent.click(screen.getByRole('checkbox', { name: /A\/B Compare/ }));

    expect(screen.getByRole('button', { name: 'Edit A' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit B' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Swap A/B' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/STANDBY/);
  });
});
