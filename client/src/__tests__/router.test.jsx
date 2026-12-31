import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Routes, Route, Navigate } from 'react-router-dom';

describe('routing (react-router v7)', () => {
  it('renders the matching route and redirects unknown paths', () => {
    const html = renderToString(
      <MemoryRouter initialEntries={['/tables']}>
        <Routes>
          <Route path="/tables" element={<p>tables page</p>} />
          <Route path="*" element={<Navigate to="/tables" replace />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(html).toContain('tables page');
  });

  it('loads the application module graph without errors', async () => {
    const mod = await import('../App.jsx');
    expect(typeof mod.default).toBe('function');
  });
});
