import { describe, it, expect, beforeEach, vi } from 'vitest';

// The socket module reads the JWT from localStorage (via ./api) and opens a
// singleton socket.io connection. Stand in for both.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

// A plain object mimicking the socket.io-client socket.
const fakeSocket = {
  auth: null,
  connected: false,
  emitted: [],
  disconnect: vi.fn(function () { return this; }),
  connect: vi.fn(function () { return this; }),
  emit(...args) { this.emitted.push(args); },
  on: vi.fn(), off: vi.fn(),
};
let createdWith = null;

vi.mock('socket.io-client', () => ({
  io: vi.fn((opts) => { createdWith = opts; fakeSocket.auth = opts.auth; return fakeSocket; }),
}));

beforeEach(() => {
  store.clear();
  fakeSocket.auth = null;
  fakeSocket.connected = false;
  fakeSocket.emitted = [];
  fakeSocket.disconnect.mockClear();
  fakeSocket.connect.mockClear();
  createdWith = null;
});

// Fresh module (and therefore a fresh socket singleton) per test.
const load = () => { vi.resetModules(); return import('../socket'); };

describe('socket auth refresh', () => {
  it('creates the singleton with the token current at page load', async () => {
    store.set('cafe_token', 'tok-page-load');
    const { getSocket } = await load();
    expect(getSocket()).toBe(fakeSocket);
    expect(createdWith.auth).toEqual({ token: 'tok-page-load' });
  });

  it('getSocket returns the same instance afterwards', async () => {
    const { getSocket } = await load();
    expect(getSocket()).toBe(fakeSocket);
    expect(getSocket()).toBe(fakeSocket);
    expect(createdWith.auth).toEqual({ token: '' });
  });

  it('refreshSocketAuth updates the handshake token AND authenticates the live socket', async () => {
    const { getSocket, refreshSocketAuth } = await load();
    getSocket(); // opened anonymously before sign-in
    fakeSocket.connected = true;

    store.set('cafe_token', 'tok-after-login');
    refreshSocketAuth();

    expect(fakeSocket.auth).toEqual({ token: 'tok-after-login' });
    expect(fakeSocket.emitted).toEqual([['authenticate', 'tok-after-login']]);
    // The connection must NOT be dropped — the staff seat is gained live.
    expect(fakeSocket.disconnect).not.toHaveBeenCalled();
  });

  it('emits the empty token on logout so the server drops the staff seat', async () => {
    store.set('cafe_token', 'tok-session');
    const { getSocket, refreshSocketAuth } = await load();
    getSocket();
    fakeSocket.connected = true;

    store.delete('cafe_token'); // getToken() → ''
    refreshSocketAuth();

    expect(fakeSocket.auth).toEqual({ token: '' });
    expect(fakeSocket.emitted).toEqual([['authenticate', '']]);
  });

  it('does nothing when there is no socket yet', async () => {
    store.set('cafe_token', 'tok');
    const { refreshSocketAuth } = await load();
    expect(() => refreshSocketAuth()).not.toThrow();
    expect(fakeSocket.emitted).toEqual([]);
    expect(createdWith).toBeNull();
  });

  it('skips the emit when the token is unchanged', async () => {
    store.set('cafe_token', 'tok-same');
    const { getSocket, refreshSocketAuth } = await load();
    getSocket();
    fakeSocket.connected = true;

    refreshSocketAuth();
    expect(fakeSocket.emitted).toEqual([]);
    expect(fakeSocket.disconnect).not.toHaveBeenCalled();
  });

  it('emits even while the socket is offline — buffered until the next connect', async () => {
    store.set('cafe_token', '');
    const { getSocket, refreshSocketAuth } = await load();
    getSocket();
    fakeSocket.connected = false;

    store.set('cafe_token', 'tok-offline');
    refreshSocketAuth();

    expect(fakeSocket.auth).toEqual({ token: 'tok-offline' });
    expect(fakeSocket.emitted).toEqual([['authenticate', 'tok-offline']]);
    expect(fakeSocket.connect).not.toHaveBeenCalled();
  });
});
