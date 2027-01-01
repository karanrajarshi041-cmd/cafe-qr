/**
 * Minimal in-memory stand-in for Cloud Firestore.
 *
 * Used by the test suite (via test/stubFirebase.js) and by the explicit local
 * demo mode (CAFE_LOCAL_DB=1) so the app can boot without Google credentials.
 * It implements the API surface `src/store.js` (and therefore every route)
 * uses: collection/doc refs, single-field queries (==, in, array-contains,
 * >=, <), orderBy/limit, count(), getAll(), batches and transactions.
 * Transactions are serialised with a mutex, which is exactly the guarantee
 * real Firestore gives us for the unique-key claims.
 *
 * Data lives only in this process — restarting the server clears it. Never
 * enable this mode for a real cafe's data.
 */
'use strict';

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

class Snapshot {
  constructor(id, value, ref) {
    this.id = String(id);
    this._value = value;
    this.ref = ref;
  }

  get exists() {
    return this._value !== undefined && this._value !== null;
  }

  data() {
    return this.exists ? clone(this._value) : undefined;
  }
}

class QuerySnapshot {
  constructor(docs) {
    this.docs = docs;
    this.size = docs.length;
    this.empty = docs.length === 0;
  }
}

function matches(doc, filters) {
  return filters.every(({ field, op, value }) => {
    const v = doc[field];
    switch (op) {
      case '==': return v === value;
      case '!=': return v !== value;
      case 'in': return Array.isArray(value) && value.some((x) => x === v);
      case 'array-contains': return Array.isArray(v) && v.some((x) => x === value);
      case '>=': return v !== undefined && v >= value;
      case '<=': return v !== undefined && v <= value;
      case '>': return v !== undefined && v > value;
      case '<': return v !== undefined && v < value;
      default: throw new Error(`fakeFirestore: unsupported operator ${op}`);
    }
  });
}

class Query {
  constructor(db, name, filters = [], order = null, limitN = null) {
    this.db = db;
    this.name = name;
    this.filters = filters;
    this.order = order;
    this.limitN = limitN;
  }

  where(field, op, value) {
    return new Query(this.db, this.name, [...this.filters, { field, op, value }], this.order, this.limitN);
  }

  orderBy(field, direction = 'asc') {
    return new Query(this.db, this.name, this.filters, { field, direction }, this.limitN);
  }

  limit(n) {
    return new Query(this.db, this.name, this.filters, this.order, n);
  }

  _rows() {
    // Documents keep their own `id` field (the numeric primary key), so the
    // Firestore document id lives beside the data, not inside it.
    const rows = [...this.db._col(this.name).entries()]
      .map(([docId, value]) => ({ docId, data: clone(value) }))
      .filter((row) => matches(row.data, this.filters));
    if (this.order) {
      const { field, direction } = this.order;
      rows.sort((a, b) => {
        const av = a.data[field];
        const bv = b.data[field];
        if (av === bv) return 0;
        return (av > bv ? 1 : -1) * (direction === 'desc' ? -1 : 1);
      });
    } else {
      rows.sort((a, b) => a.docId.localeCompare(b.docId, 'en', { numeric: true }));
    }
    return this.limitN ? rows.slice(0, this.limitN) : rows;
  }

  async get() {
    const docs = this._rows().map((row) => new Snapshot(
      row.docId, row.data, new DocRef(this.db, this.name, row.docId),
    ));
    return new QuerySnapshot(docs);
  }

  count() {
    return {
      get: async () => ({ data: () => ({ count: this._rows().length }) }),
    };
  }
}

class DocRef {
  constructor(db, name, id) {
    this.db = db;
    this.name = name;
    this.id = String(id);
  }

  get path() { return `${this.name}/${this.id}`; }

  async get() {
    return new Snapshot(this.id, clone(this.db._col(this.name).get(this.id)), this);
  }

  async set(data, opts = {}) {
    const col = this.db._col(this.name);
    const existing = col.get(this.id);
    const next = opts && opts.merge && existing ? { ...existing, ...clone(data) } : clone(data);
    col.set(this.id, next);
  }

  async update(data) {
    const col = this.db._col(this.name);
    const existing = col.get(this.id);
    if (existing === undefined) {
      const err = new Error(`No document to update: ${this.path}`);
      err.code = 'NOT_FOUND';
      throw err;
    }
    col.set(this.id, { ...existing, ...clone(data) });
  }

  async delete() {
    this.db._col(this.name).delete(this.id);
  }
}

class CollectionRef extends Query {
  doc(id) {
    return new DocRef(this.db, this.name, id);
  }

  add(data) {
    const ref = this.doc(this.db._nextAutoId());
    return ref.set(data).then(() => ref);
  }
}

class Transaction {
  constructor(db) {
    this.db = db;
    this.ops = [];
  }

  async get(ref) {
    return new Snapshot(ref.id, clone(this.db._col(ref.name).get(ref.id)), ref);
  }

  set(ref, data, opts = {}) {
    const col = this.db._col(ref.name);
    const existing = col.get(ref.id);
    const next = opts && opts.merge && existing ? { ...existing, ...clone(data) } : clone(data);
    this.ops.push(() => col.set(ref.id, next));
  }

  update(ref, data) {
    const col = this.db._col(ref.name);
    this.ops.push(() => {
      const existing = col.get(ref.id);
      if (existing === undefined) {
        const err = new Error(`No document to update: ${ref.path}`);
        err.code = 'NOT_FOUND';
        throw err;
      }
      col.set(ref.id, { ...existing, ...clone(data) });
    });
  }

  delete(ref) {
    const col = this.db._col(ref.name);
    this.ops.push(() => col.delete(ref.id));
  }
}

class WriteBatch {
  constructor(db) {
    this.db = db;
    this.ops = [];
  }

  set(ref, data, opts = {}) {
    const col = this.db._col(ref.name);
    const existing = col.get(ref.id);
    const next = opts && opts.merge && existing ? { ...existing, ...clone(data) } : clone(data);
    this.ops.push(() => col.set(ref.id, next));
    return this;
  }

  update(ref, data) {
    const col = this.db._col(ref.name);
    this.ops.push(() => col.set(ref.id, { ...(col.get(ref.id) || {}), ...clone(data) }));
    return this;
  }

  delete(ref) {
    const col = this.db._col(ref.name);
    this.ops.push(() => col.delete(ref.id));
    return this;
  }

  async commit() {
    for (const op of this.ops) op();
    this.ops = [];
  }
}

class FakeDb {
  constructor() {
    this.collections = new Map();
    this._lock = Promise.resolve();
    this._inTransaction = false;
    this._autoId = 0;
  }

  _col(name) {
    if (!this.collections.has(name)) this.collections.set(name, new Map());
    return this.collections.get(name);
  }

  _nextAutoId() {
    this._autoId += 1;
    return `auto_${this._autoId}`;
  }

  collection(name) {
    return new CollectionRef(this, name);
  }

  batch() {
    return new WriteBatch(this);
  }

  getAll(...refs) {
    const flat = refs.flat();
    return Promise.all(flat.map((ref) => ref.get()));
  }

  async runTransaction(fn) {
    if (this._inTransaction) throw new Error('fakeFirestore: nested transactions are not supported');
    // Serialise transactions the way Firestore serialises conflicting commits.
    const previous = this._lock;
    let release;
    this._lock = new Promise((resolve) => { release = resolve; });
    await previous;
    this._inTransaction = true;
    try {
      const tx = new Transaction(this);
      const result = await fn(tx);
      for (const op of tx.ops) op();
      return result;
    } finally {
      this._inTransaction = false;
      release();
    }
  }

  /** Test helper: wipe every collection. */
  reset() {
    this.collections.clear();
  }
}

module.exports = { FakeDb, Query, QuerySnapshot, Snapshot };
