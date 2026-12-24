// Login checks on the admin, report, stock and internal invoice routes.
// Uses fake users and a stubbed app database: no live data is read or written,
// and app.js (ports, WhatsApp, reminders, DBF watchers) is never started.
process.env.JWT_SECRET = 'test-secret';
process.env.DBF_FOLDER_PATH = ''; // keeps the live orders.json mirror watcher off

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');

const SERVER = path.join(__dirname, '..');
const USERS = [
  { id: 1, name: 'Admin', routeAccess: ['Admin'] },
  { id: 2, name: 'Billing', routeAccess: ['Invoicing'] },
  { id: 3, name: 'Cash', routeAccess: ['Cash Receipts'] },
];

const realReadFile = fs.promises.readFile;
fs.promises.readFile = (file, ...rest) =>
  path.basename(String(file)) === 'users.json'
    ? Promise.resolve(JSON.stringify(USERS))
    : realReadFile(file, ...rest);

const noWrites = async (file) => { throw new Error(`test tried to write ${file}`); };
fs.promises.writeFile = noWrites;
fs.promises.appendFile = noWrites;
global.setInterval = () => ({ unref() {} }); // no background jobs

const stub = (file, exports) => {
  const id = require.resolve(file.startsWith('.') || file.includes('/') ? path.join(SERVER, file) : file);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
stub('db/app/appDb.js', {
  initDb: () => new Promise(() => {}), // never resolves, so no background jobs start
  getSession: async (token) =>
    token === 'app-admin' ? { party_code: 'ADMIN' } : token === 'app-customer' ? { party_code: 'BG001' } : null,
});

// Several app route files open the live SQLite file themselves
const fakeDb = new Proxy(function () {}, {
  get: (_, key) => (key === 'then' ? undefined : () => fakeDb),
  construct: () => fakeDb,
});
const sqlite = { Database: fakeDb };
sqlite.verbose = () => sqlite;
stub('sqlite3', sqlite);

const { requireStaff } = require('../middleware/staffAuth');
const middleware = require('../routes/middleware');

const token = (userId, secret = 'test-secret', opts = {}) => jwt.sign({ userId }, secret, opts);
const ADMIN = token(1);
const BILLING = token(2);
const CASH = token(3);

const serve = async (t, app) => {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return async (method, url, bearer, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method,
      redirect: 'manual',
      headers: { ...(bearer && { Authorization: `Bearer ${bearer}` }), ...headers },
    });
    return res.status;
  };
};

// Loads the real app router, then replaces every handler after the guard, so a
// request that passes the guard answers 299 instead of touching live data.
const guardedAppRouter = () => {
  const router = require('../routes/app/index');
  const admin = router.stack.filter((l) => l.route && l.route.path.startsWith('/admin/'));
  for (const layer of admin) {
    const last = layer.route.stack[layer.route.stack.length - 1];
    last.handle = (req, res) => res.sendStatus(299);
  }
  return { router, admin };
};

test('every /api/app/admin route rejects anonymous, invalid and customer tokens', async (t) => {
  const { router, admin } = guardedAppRouter();
  assert.ok(admin.length >= 35, `found ${admin.length} admin routes`);
  const call = await serve(t, express().use('/api/app', router));
  const bad = {
    none: null,
    garbage: 'abc',
    'wrong secret': token(1, 'other'),
    expired: token(1, 'test-secret', { expiresIn: -10 }),
    'deleted user': token(99),
    customer: 'app-customer',
  };
  for (const { route } of admin) {
    const method = Object.keys(route.methods)[0].toUpperCase();
    const url = '/api/app' + route.path.replace(/:\w+/g, '1');
    for (const [name, value] of Object.entries(bad)) {
      assert.strictEqual(await call(method, url, value), 401, `${method} ${url} with ${name} token`);
    }
    assert.strictEqual(await call(method, url, ADMIN), 299, `${method} ${url} as admin`);
    assert.strictEqual(await call(method, url, 'app-admin'), 299, `${method} ${url} as app admin`);
  }
});

test('staff only reach the admin routes their access covers', async (t) => {
  const call = await serve(t, express().use('/api/app', guardedAppRouter().router));
  assert.strictEqual(await call('PATCH', '/api/app/admin/orders/1/mark-invoiced', BILLING), 299);
  assert.strictEqual(await call('PATCH', '/api/app/admin/orders/1/mark-invoiced', CASH), 403);
  assert.strictEqual(await call('PATCH', '/api/app/admin/users/BG001/reset-password', BILLING), 403);
  assert.strictEqual(await call('GET', '/api/app/admin/orders', BILLING), 403);
});

test('requireStaff checks login and access', async (t) => {
  const app = express();
  app.get('/any', requireStaff(), (req, res) => res.sendStatus(200));
  app.get('/admin', requireStaff('Admin'), (req, res) => res.sendStatus(200));
  const call = await serve(t, app);
  assert.strictEqual(await call('GET', '/any'), 401);
  assert.strictEqual(await call('GET', '/any', CASH), 200);
  assert.strictEqual(await call('GET', '/admin', CASH), 403);
  assert.strictEqual(await call('GET', '/admin', ADMIN), 200);
});

test('the global middleware cannot be skipped with a PDF header or path', async (t) => {
  const app = express();
  app.use(middleware);
  app.use((req, res) => res.sendStatus(200));
  const call = await serve(t, app);
  const pdf = { Accept: 'application/pdf' };
  for (const url of ['/api/stock', '/api/reports/party-ledger', '/api/dashboard/pdf/x', '/api/dbf-invoice-pdf/x']) {
    assert.strictEqual(await call('GET', url, null, pdf), 401, url);
    assert.strictEqual(await call('GET', url, CASH), 200, url);
  }
  assert.strictEqual(await call('GET', '/users', null, pdf), 302);
});

test('app.js mounts stock and reports after the middleware, and guards invoice data', () => {
  const src = fs.readFileSync(path.join(SERVER, 'app.js'), 'utf8');
  const guard = src.indexOf('app.use(middleware);');
  assert.ok(guard > 0);
  assert.ok(src.indexOf('app.use(stockRoutes)') > guard);
  assert.ok(src.indexOf("app.use('/api/reports', reportRoutes)") > guard);
  assert.match(src, /app\.use\("\/api\/internal\/invoice-data", requireStaff\(\), /);
});
