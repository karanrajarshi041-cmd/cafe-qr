/* API client with JWT, JSON handling and error propagation. */
const TOKEN_KEY = 'cafe_token';

export const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
export const setToken = (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class ApiError extends Error {
  constructor(message, status, data) { super(message); this.status = status; this.data = data; }
}

async function request(path, { method = 'GET', body, formData, signal } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: formData || (body !== undefined ? JSON.stringify(body) : undefined),
    signal,
  });

  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) data = await res.json();
  else if (!res.ok) data = { error: await res.text() };

  if (!res.ok) {
    if (res.status === 401 && getToken()) {
      // expired/invalid session
      localStorage.removeItem(TOKEN_KEY);
      if (!location.hash.startsWith('#/t/')) location.hash = '#/login';
    }
    throw new ApiError((data && data.error) || `Request failed (${res.status})`, res.status, data);
  }
  return data;
}

export const api = {
  get: (p, opts) => request(p, opts),
  post: (p, body, opts) => request(p, { ...opts, method: 'POST', body }),
  put: (p, body, opts) => request(p, { ...opts, method: 'PUT', body }),
  patch: (p, body, opts) => request(p, { ...opts, method: 'PATCH', body }),
  del: (p, opts) => request(p, { ...opts, method: 'DELETE' }),
  /** Multipart upload. Pass { method: 'PUT' } to replace an existing resource. */
  upload: (p, formData, opts) => request(p, { method: 'POST', ...opts, formData }),
};

/** Trigger a file download for an authenticated endpoint. */
export async function download(path, fallbackName) {
  const token = getToken();
  const res = await fetch(`/api${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    let msg = 'Download failed';
    try { msg = (await res.json()).error || msg; } catch { /* body was not JSON; keep the generic message */ }
    throw new Error(msg);
  }
  const cd = res.headers.get('content-disposition') || '';
  const m = cd.match(/filename="?([^";]+)"?/);
  const name = m ? m[1] : fallbackName;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const inr0 = (n) => `₹${Math.round(Number(n || 0)).toLocaleString('en-IN')}`;

/** Parse a server timestamp (SQLite UTC "YYYY-MM-DD HH:MM:SS" or ISO) into a Date. */
export const ts = (s) => {
  if (!s) return new Date(NaN);
  const str = String(s);
  return new Date(str.includes('T') || str.includes('Z') ? str : str.replace(' ', 'T') + 'Z');
};
export const timeAgo = (s) => {
  const diff = (Date.now() - ts(s).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
};
export const fmtTime = (s) => ts(s).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
export const fmtDate = (s) => ts(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
