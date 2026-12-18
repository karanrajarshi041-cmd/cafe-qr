const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-reset-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
const db = require('../src/db');
const { signToken } = require('../src/auth');
const { server, io } = require('../src/index');
let base, managerToken, cashierToken;

before(async () => {
  const insert = db.prepare('INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)');
  const manager = insert.run('Manager', 'manager@test', 'unused', 'manager').lastInsertRowid;
  const cashier = insert.run('Cashier', 'cashier@test', 'unused', 'cashier').lastInsertRowid;
  managerToken = signToken({ id: manager, role: 'manager', name: 'Manager' });
  cashierToken = signToken({ id: cashier, role: 'cashier', name: 'Cashier' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise(resolve => io.close(resolve));
  db.close(); fs.rmSync(dir, { recursive: true, force: true });
});
function fixture(n, payment = false) {
  const table = db.prepare("INSERT INTO tables (table_number,token,status) VALUES (?,?,'occupied')").run(`T${n}`, `token-${n}`).lastInsertRowid;
  const session = db.prepare('INSERT INTO table_sessions (table_id) VALUES (?)').run(table).lastInsertRowid;
  const order = db.prepare("INSERT INTO orders (order_number,table_id,session_id,status,total) VALUES (?,?,?,'served',930)").run(`ORD-${n}`, table, session).lastInsertRowid;
  const bill = db.prepare("INSERT INTO bills (bill_number,table_id,session_id,status,total,due) VALUES (?,?,?,'open',930,930)").run(`INV-${n}`, table, session).lastInsertRowid;
  db.prepare('INSERT INTO bill_orders (bill_id,order_id) VALUES (?,?)').run(bill, order);
  if (payment) db.prepare("INSERT INTO payments (bill_id,amount,method,status) VALUES (?,100,'cash','success')").run(bill);
  return { table, session, order, bill, body: { discard_unpaid: true, session_id: session, bill_ids: [bill], order_ids: [order] } };
}
async function reset(f, token, body = f.body) {
  const r = await fetch(`${base}/api/tables/${f.table}/reset`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
}
test('manager can explicitly discard an unpaid session while retaining history', async () => {
  const f = fixture(1);
  assert.equal((await reset(f, managerToken, {})).status, 400);
  assert.equal((await reset(f, managerToken)).status, 200);
  assert.equal(db.prepare('SELECT status FROM tables WHERE id=?').get(f.table).status, 'available');
  assert.equal(db.prepare('SELECT status FROM bills WHERE id=?').get(f.bill).status, 'void');
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(f.order).status, 'cancelled');
  assert.equal(db.prepare('SELECT status FROM table_sessions WHERE id=?').get(f.session).status, 'closed');
});
test('payment history, stale confirmation and cashier access are rejected without changes', async () => {
  const f = fixture(2, true);
  assert.equal((await reset(f, cashierToken)).status, 403);
  assert.equal((await reset(f, managerToken, { ...f.body, order_ids: [] })).status, 409);
  assert.equal((await reset(f, managerToken)).status, 400);
  assert.equal(db.prepare('SELECT status FROM bills WHERE id=?').get(f.bill).status, 'open');
  assert.equal(db.prepare('SELECT status FROM table_sessions WHERE id=?').get(f.session).status, 'open');
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(f.order).status, 'served');
});
