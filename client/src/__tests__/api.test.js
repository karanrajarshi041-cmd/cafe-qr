import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The API client reads localStorage and window.location, which do not exist in
// the Node test environment, so provide minimal stand-ins.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.location = { hash: '' };

const { api, ApiError, inr, inr0, setToken, getToken } = await import('../api.js');

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('api client', () => {
  let fetchMock;
  beforeEach(() => {
    store.clear();
    location.hash = '';
    fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('sends the bearer token and parses JSON', async () => {
    setToken('tok-123');
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true }));
    const data = await api.get('/dashboard');
    expect(data).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/dashboard');
    expect(init.headers.Authorization).toBe('Bearer tok-123');
  });

  it('serialises JSON bodies with a content type', async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { id: 7 }));
    await api.post('/orders', { qty: 2 });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({ qty: 2 });
  });

  it('turns server errors into ApiError with the server message', async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { error: 'Bill is already paid' }));
    const err = await api.post('/bills/1/pay', {}).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
    expect(err.message).toBe('Bill is already paid');
  });

  it('clears the session on 401 when a token was present', async () => {
    setToken('stale');
    fetchMock.mockResolvedValue(jsonResponse(401, { error: 'Authentication required' }));
    await expect(api.get('/auth/me')).rejects.toThrow('Authentication required');
    expect(getToken()).toBe('');
    expect(location.hash).toBe('#/login');
  });

  it('upload replaces an existing resource with PUT when asked', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { dish_name: 'Latte' }));
    const fd = new FormData();
    await api.upload('/menu/dishes/9', fd, { method: 'PUT' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/menu/dishes/9');
    expect(init.method).toBe('PUT');
    expect(init.body).toBe(fd);
  });

  it('upload defaults to POST for new resources', async () => {
    fetchMock.mockResolvedValue(jsonResponse(201, { id: 1 }));
    await api.upload('/menu/dishes', new FormData());
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
  });
});

describe('money formatting', () => {
  it('formats rupees with Indian grouping', () => {
    expect(inr(1234567.5)).toBe('₹12,34,567.5');
    expect(inr(undefined)).toBe('₹0');
  });
  it('rounds whole-rupee totals', () => {
    expect(inr0(99.6)).toBe('₹100');
  });
});
