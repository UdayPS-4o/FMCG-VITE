require('dotenv').config({ path: require('path').join(__dirname, '.env'), override: true });
const express = require('express');
const bodyParser = require('body-parser');
var cookieParser = require('cookie-parser');
const fsAsync = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const morgan = require('morgan');
const http = require('http');
const https = require('https');
const app = express();

// ── Darkside API reverse proxy ──────────────────────────────────────────────
// Forward all requests for api.adcancel.online to the darkside backend on :3456
const httpProxy = require('http-proxy');
const darksideProxy = httpProxy.createProxyServer({ target: 'http://localhost:3456', changeOrigin: false, ws: true });
darksideProxy.on('error', (err, req, res) => {
  console.error('[DarksideProxy] Error:', err.message);
  if (!res.headersSent) res.status(502).json({ error: 'Bad Gateway', message: 'Darkside backend unreachable' });
});
app.use((req, res, next) => {
  const host = (req.headers.host || '').replace(/:\d+$/, '');
  if (host === 'api.adcancel.online') {
    console.log('[DarksideProxy] → ' + req.method + ' ' + req.url);
    return darksideProxy.web(req, res);
  }
  next();
});

// ── /api/flow reverse-proxy → flow-api (port 3190, src/flow-api.js) ────────
// Data endpoints for the cxbot Flow Builder (balance / ledger / bill).
// GET only; flow-api itself checks the x-flow-key header.
// Example: GET /api/flow/balance?phone=91... → GET http://127.0.0.1:3190/flow/balance?phone=91...
app.use('/api/flow', (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'method not allowed' });
  const proxyReq = require('http').request(
    {
      hostname: '127.0.0.1',
      port: 3190,
      path: '/flow' + (req.url || ''),
      method: 'GET',
      headers: { 'x-flow-key': req.headers['x-flow-key'] || '' },
      timeout: 90000,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, { 'content-type': proxyRes.headers['content-type'] || 'application/json' });
      proxyRes.pipe(res, { end: true });
    }
  );
  proxyReq.on('timeout', () => proxyReq.destroy(new Error('timeout')));
  proxyReq.on('error', (err) => {
    console.error('[PROXY /api/flow] Error forwarding to port 3190:', err.message);
    if (!res.headersSent) res.status(502).json({ ok: false, error: 'flow-api unavailable' });
  });
  proxyReq.end();
});
// ────────────────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 8000;

// Ensure DBF folder path is set before loading any modules that depend on it
if (!process.env.DBF_FOLDER_PATH) {
  const defaultDbfPath = path.join(__dirname, '..', 'd01-2324');
  process.env.DBF_FOLDER_PATH = defaultDbfPath;
  console.log(`[INIT] DBF_FOLDER_PATH not set. Using default: ${defaultDbfPath}`);
}

const io = require('socket.io');
const {
  redirect,
  getDbfData,
  getCmplData,
  ensureDirectoryExistence,
  saveDataToJsonFile,
} = require('./routes/utilities');

const cors = require('cors');
app.use(
  cors({
    origin: function (origin, callback) {
      const allowedOrigins = [
        'http://localhost:3000',
        'http://localhost:3001',
        'http://127.0.0.1:3000',
        'http://127.0.0.1:3001',
        'https://ekta-enterprises.com',
        'https://test.ekta-enterprises.com',
        'https://app.ekta-enterprises.com',
        'https://server.udayps.cfd',
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        // Add any other domain that needs access
      ];

      // Allow requests with no origin (like mobile apps, curl, postman)
      if (!origin) {
        return callback(null, true);
      }

      if (allowedOrigins.indexOf(origin) !== -1 || process.env.NODE_ENV !== 'production') {
        callback(null, true);
      } else {
        console.log('CORS: Blocked origin:', origin);
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'if-none-match', 'ETag', 'Cache-Control'],
  })
);



app.use(morgan('dev'));
app.use(cookieParser());

const spawn = require('child_process').spawn;// app.use(express.static(80/public'));
app.use(bodyParser.json({
  limit: '200mb',
  // Payout webhooks are signed over the raw body, so keep a copy for that path
  verify: (req, res, buf) => { if (req.originalUrl.startsWith('/api/salary/payout-webhook')) req.rawBody = buf; },
})); // for parsing application/json with increased limit for images
app.use(bodyParser.urlencoded({ extended: true, limit: '200mb' })); // for parsing application/x-www-form-urlencoded

// This host is the API only — the web app is served by Vercel. Send the UI entry points there.
// Static files (uploads, images, PDFs…) below are still served.
const WEB_APP_URL = 'https://test.ekta-enterprises.com';
app.get(['/', '/index.html'], (req, res) => res.redirect(WEB_APP_URL));
// Browsers that cached the old web app here keep loading it via its service worker;
// replace that worker with one that unregisters itself and reloads into the redirect.
app.get('/sw.js', (req, res) => {
  res.type('application/javascript').set('Cache-Control', 'no-store').send(
    "self.addEventListener('install',()=>self.skipWaiting());" +
    "self.addEventListener('activate',e=>e.waitUntil(self.registration.unregister()" +
    ".then(()=>self.clients.matchAll({type:'window'})).then(cs=>cs.forEach(c=>c.navigate(c.url)))));"
  );
});

app.use(express.static(path.join(__dirname, 'public'), { index: false }));

// Serve PDFs statically from the db/pdfs directory (internal legacy path)
app.use('/db/pdfs', express.static(path.join(__dirname, 'db', 'pdfs')));

// â”€â”€ Public PDF hosting for WhatsApp API attachments â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// The AOC WhatsApp API requires a *publicly reachable* HTTPS URL for document
// attachments.  We expose invoice PDFs here â€” no auth middleware is applied to
// this path so the external API server can download the file.
//
// Public URL pattern:
//   https://server.ekta-enterprises.com/api/invoice-pdfs/<series>-<billNo>-<hash>.pdf
//
// This route is intentionally registered BEFORE the auth middleware (app.use(middleware))
// so that the AOC API (which has no session cookie) can GET the PDF.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.use('/api/invoice-pdfs', express.static(path.join(__dirname, 'db', 'pdfs'), {
  // Only serve .pdf files from this route for safety
  index: false,
  setHeaders: (res, filePath) => {
    if (!filePath.toLowerCase().endsWith('.pdf')) {
      res.status(403).end();
    }
  },
}));

const pdfRoutes = require('./routes/get/pdf');
app.use("/api/generate-pdf", pdfRoutes.router);

// Add the internal data route BEFORE the main middleware
const { requireStaff } = require('./middleware/staffAuth');
const internalInvoiceDataRoutes = require('./routes/get/internalInvoiceData');
app.use("/api/internal/invoice-data", requireStaff(), internalInvoiceDataRoutes);

// use external routes from ./routes/login.js
const loginRoutes = require('./routes/login');
app.use(loginRoutes);

// App Routes
const appRoutes = require('./routes/app/index');
app.use('/api/app', appRoutes);

// Alexa skill webhook â€” registered BEFORE auth middleware so Amazon can POST to it
const alexaRoutes = require('./routes/alexa');
app.use('/api/alexa', alexaRoutes);

// Register dashboard routes
// Register messages routes (No auth required for mobile app to send pickup requests)
const messagesRoutes = require('./routes/messages');
app.use('/api/messages', messagesRoutes);

// WhatsApp Webhook from CXBot
const whatsappWebhook = require('./routes/webhook/index');
app.use('/api/webhook', whatsappWebhook);

// WhatsApp Web UI â€” conversation viewer
const whatsappUiRoutes = require('./routes/whatsapp-ui');
app.use('/api/whatsapp-ui', whatsappUiRoutes);


// â”€â”€ /whatsapp reverse-proxy â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Contract: this server terminates TLS for server.ekta-enterprises.com.
// Any request arriving at /whatsapp/* has the prefix stripped and is
// forwarded to the whatsapp microservice (whatsapp.js) on port 4292:
//
//   /whatsapp/webhook  â†’  http://127.0.0.1:4292/webhook
//   /whatsapp/send     â†’  http://127.0.0.1:4292/send
//   /whatsapp/files/<file> â†’ http://127.0.0.1:4292/files/<file>
//   /whatsapp/health   â†’  http://127.0.0.1:4292/health
//
// whatsapp.js MUST be running before requests reach these paths.
// Uses req.body (already parsed by bodyParser above) instead of req.pipe â€”
// the request stream is already drained by the global bodyParser middleware,
// so piping it directly hangs on any POST (bodyParser consumed it already).
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.use('/whatsapp', (req, res) => {
  const WHATSAPP_PORT = process.env.WHATSAPP_PORT || 4292;
  // Strip /whatsapp prefix â€” req.url already has it removed by Express
  const targetPath = req.url || '/';

  const hasBody = req.body && Object.keys(req.body).length > 0;
  const bodyString = hasBody ? JSON.stringify(req.body) : '';

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port    : WHATSAPP_PORT,
      path    : targetPath,
      method  : req.method,
      headers : {
        ...req.headers,
        host            : `127.0.0.1:${WHATSAPP_PORT}`,
        'content-type'  : 'application/json',
        'content-length': Buffer.byteLength(bodyString),
        'x-forwarded-for': req.ip || req.connection.remoteAddress,
        'x-forwarded-proto': 'https',
        'x-forwarded-host' : req.headers.host || 'server.ekta-enterprises.com',
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    }
  );

  proxyReq.on('error', (err) => {
    console.error('[PROXY /whatsapp] Error forwarding to port 4292:', err.message);
    if (!res.headersSent) {
      res.status(502).json({
        error  : 'Bad Gateway',
        detail : 'whatsapp service unavailable on port 4292',
        message: err.message,
      });
    }
  });

  if (bodyString) proxyReq.write(bodyString);
  proxyReq.end();
});
// â”€â”€ /api/whatsapp reverse-proxy â†’ fmcg-api (port 3188) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Strips /api/whatsapp prefix and forwards to the standalone API server.
// Example: POST /api/whatsapp/balance â†’ POST http://127.0.0.1:3188/api/balance
// Registered BEFORE middleware so it bypasses auth.
// Uses req.body (already parsed by bodyParser) instead of req.pipe to avoid
// double-reading the consumed request stream.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.use('/api/whatsapp', (req, res) => {
  const API_PORT = 3188;
  // req.url is stripped of /api/whatsapp by Express.
  // For /api/whatsapp/balance â†’ req.url="/balance" â†’ target="/api/balance"
  // For /api/whatsapp        â†’ req.url="/"       â†’ show info (not forwarded)
  const suffix = req.url || '';

  // â”€â”€ LOG FULL REQUEST so we can debug CX BOT live flow â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  console.log('[CXBOT /api/whatsapp] Method:', req.method, '| URL:', req.url);
  console.log('[CXBOT /api/whatsapp] Headers:', JSON.stringify(req.headers, null, 2));
  console.log('[CXBOT /api/whatsapp] Query:', JSON.stringify(req.query));
  console.log('[CXBOT /api/whatsapp] Body:', JSON.stringify(req.body));
  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


  // â”€â”€ Normalize phoneNumber param â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // CX BOT sends {{contact.phone}} as "+919179174888" or "919179174888".
  // The FMCG API expects a 10-digit Indian mobile number ("9179174888").
  // Strip leading '+', then strip country code '91' if number is 12 digits,
  // then strip leading '0' if number is 11 digits.
  let normalizedSuffix = suffix;
  if (suffix.includes('phoneNumber=')) {
    normalizedSuffix = suffix.replace(
      /([?&]phoneNumber=)([^&]*)/g,
      (match, key, val) => {
        let num = decodeURIComponent(val).replace(/\s+/g, '');
        num = num.replace(/^\+/, '');          // remove leading +
        if (num.length === 12 && num.startsWith('91')) num = num.slice(2); // +91xxxxxxxxxx â†’ 10 digits
        if (num.length === 11 && num.startsWith('0'))  num = num.slice(1); // 0xxxxxxxxxx  â†’ 10 digits
        return key + encodeURIComponent(num);
      }
    );
  }

  const targetPath = normalizedSuffix === '/' ? '/' : '/api' + normalizedSuffix;

  // Redirect bare /api/whatsapp to the API info
  if (suffix === '/' || !suffix) {
    return res.status(200).json({
      service: 'FMCG Business API Proxy',
      target: `http://127.0.0.1:${API_PORT}/`,
      endpoints: [
        'GET /api/whatsapp/balance?phoneNumber=',
        'GET /api/whatsapp/ledger?phoneNumber=',
        'GET /api/whatsapp/ledger/old?phoneNumber=',
        'GET /api/whatsapp/bill?phoneNumber=&billNumber=',
        'GET /api/whatsapp/stock?company=&phoneNumber=',
        'GET /api/whatsapp/rate?phoneNumber=',
        'GET /api/whatsapp/send-message?phoneNumber=',
        'GET  /api/backup/status',
        'POST /api/backup/trigger',
      ],
      docs: 'https://server.ekta-enterprises.com/api/whatsapp/balance?phoneNumber=9876543210',
    });
  }

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: API_PORT,
      path: targetPath,
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        'x-forwarded-for': req.ip || req.connection.remoteAddress,
        'x-forwarded-proto': 'https',
        'x-forwarded-host': req.headers.host || 'server.ekta-enterprises.com',
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    }
  );

  proxyReq.on('error', (err) => {
    console.error('[PROXY /api/whatsapp] Error forwarding to port 3188:', err.message);
    if (!res.headersSent) {
      res.status(502).json({
        error: 'Bad Gateway',
        detail: 'FMCG API service unavailable on port 3188',
        message: err.message,
      });
    }
  });

  // Forward the parsed body instead of piping the consumed stream
  if (req.body && Object.keys(req.body).length > 0) {
    proxyReq.write(JSON.stringify(req.body));
  }
  proxyReq.end();
});
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// â”€â”€ /api/files reverse-proxy â†’ fmcg-api (port 3188) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Forwards static file requests (PDFs, XLS) from the public domain to the
// API server's file server.
// Example: GET /api/files/LEDGER/9876543210.pdf â†’ GET http://127.0.0.1:3188/files/LEDGER/9876543210.pdf
// Registered BEFORE middleware so it bypasses auth.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.use('/api/files', (req, res) => {
  const API_PORT = 3188;
  // Express strips /api/files from req.url, so we prepend /files for the upstream
  const suffix = req.url || '';
  const targetPath = '/files' + suffix;

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: API_PORT,
      path: targetPath,
      method: req.method,
      headers: {
        'x-forwarded-for': req.ip || req.connection.remoteAddress,
        'x-forwarded-proto': 'https',
        'x-forwarded-host': req.headers.host || 'server.ekta-enterprises.com',
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    }
  );

  proxyReq.on('error', (err) => {
    console.error('[PROXY /api/files] Error forwarding to port 3188:', err.message);
    if (!res.headersSent) {
      res.status(502).json({
        error: 'Bad Gateway',
        detail: 'FMCG API file server unavailable on port 3188',
        message: err.message,
      });
    }
  });

  proxyReq.end();
});
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// â”€â”€ /files reverse-proxy â†’ fmcg-api (port 3188) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Public file downloads â€” mirrors the /api/files proxy above so both
// /files/* and /api/files/* work (the shorter path is what the API returns).
// Example: GET /files/LEDGER/9876543210.pdf â†’ GET http://127.0.0.1:3188/files/LEDGER/9876543210.pdf
// Registered BEFORE middleware so it bypasses auth.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.use('/files', (req, res) => {
  const API_PORT = 3188;
  // Express strips /files from req.url, prepend it back for upstream
  const suffix = req.url || '';
  const targetPath = '/files' + suffix;

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: API_PORT,
      path: targetPath,
      method: req.method,
      headers: {
        'x-forwarded-for': req.ip || req.connection.remoteAddress,
        'x-forwarded-proto': 'https',
        'x-forwarded-host': req.headers.host || 'server.ekta-enterprises.com',
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    }
  );

  proxyReq.on('error', (err) => {
    console.error('[PROXY /files] Error forwarding to port 3188:', err.message);
    if (!res.headersSent) {
      res.status(502).json({
        error: 'Bad Gateway',
        detail: 'FMCG API file server unavailable on port 3188',
        message: err.message,
      });
    }
  });

  proxyReq.end();
});
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// â”€â”€ /pay reverse-proxy â†’ fmcg-api (port 3188) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// UPI app deep-link redirect pages (PhonePe/GPay/Paytm) served from fmcg-api.
app.use('/pay', (req, res) => {
  const API_PORT = 3188;
  const suffix = req.url || '';
  const targetPath = '/pay' + suffix;

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: API_PORT,
      path: targetPath,
      method: req.method,
      headers: {
        'x-forwarded-for': req.ip || req.connection.remoteAddress,
        'x-forwarded-proto': 'https',
        'x-forwarded-host': req.headers.host || 'server.ekta-enterprises.com',
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    }
  );

  proxyReq.on('error', (err) => {
    console.error('[PROXY /pay] Error forwarding to port 3188:', err.message);
    if (!res.headersSent) {
      res.status(502).json({
        error: 'Bad Gateway',
        detail: 'FMCG API unavailable on port 3188',
        message: err.message,
      });
    }
  });

  proxyReq.end();
});
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// â”€â”€ /api/backup reverse-proxy â†’ fmcg-api (port 3188) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Backups: GET /api/backup/status, POST /api/backup/trigger
// Registered BEFORE middleware so it bypasses auth.
app.use('/api/backup', (req, res) => {
  const API_PORT = 3188;
  const suffix = req.url || '';
  const targetPath = '/api/backup' + suffix;

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: API_PORT,
      path: targetPath,
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        'x-forwarded-for': req.ip || req.connection.remoteAddress,
        'x-forwarded-proto': 'https',
        'x-forwarded-host': req.headers.host || 'server.ekta-enterprises.com',
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    }
  );

  proxyReq.on('error', (err) => {
    console.error('[PROXY /api/backup] Error forwarding to port 3188:', err.message);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Bad Gateway', detail: 'FMCG API backup service unavailable on port 3188' });
    }
  });

  proxyReq.end();
});
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// set middleware to check if user is logged in
// Apply this BEFORE routes that need authentication
const middleware = require('./routes/middleware');
app.use(middleware);

// Stock and reports need a logged-in user, so they are mounted after the middleware
const stockRoutes = require('./routes/stock');
app.use(stockRoutes);
const reportRoutes = require('./routes/reports');
app.use('/api/reports', reportRoutes);  // this is the main route for the reports

const dashboardRoutes = require('./routes/dashboard');
app.use('/api/dashboard/kpis', require('./routes/dashboard-kpis'));
app.use('/api/dashboard', dashboardRoutes);

// Register push notification routes
const { router: pushRouter } = require('./routes/push');
app.use('/api/push', pushRouter);

// Android app: latest version and download, used by the in-app updater
app.use('/api/app-update', require('./routes/appUpdate'));

// Notification Suite → WA Promotions (WhatsApp carousel templates)
app.use('/api/wa-promotions', require('./routes/waPromotions'));

// 12:45 PM IST push reminder to users who haven't marked attendance
require('./utils/attendanceReminder').startAttendanceReminder();

const billsRoutes = require('./routes/bills');
app.use('/api', billsRoutes);

const godownRoutes = require('./routes/godowns');
app.use('/api', godownRoutes);

const shikharSchemeRoutes = require('./routes/shikhar_scheme');
app.use('/api', shikharSchemeRoutes);

const godrejSchemeRoutes = require('./routes/godrej_scheme');
app.use('/api/godrej-schemes', godrejSchemeRoutes);

const godrejImportRoutes = require('./routes/godrejImport');
app.use('/api/godrej-import', godrejImportRoutes);


const slinkRoutes = require('./routes/slink');
const orcusRoutes = require('./routes/orcusRoutes');
app.use(express.static(path.join(__dirname, '.', 'dist'), { index: false }));
app.use('/slink', slinkRoutes);
app.use('/', orcusRoutes);

// Register merge routes for DBF syncing
const accountMasterMergeRoutes = require('./routes/merge/account-master');
app.use('/api/merge/account-master', accountMasterMergeRoutes);

// Register invoicing merge routes
const invoicingMergeRoutes = require('./routes/merge/invoicing');
app.use('/api/merge/invoicing', invoicingMergeRoutes);

// Register godown transfer merge routes
const godownTransferMergeRoutes = require('./routes/merge/godown-transfer');
app.use('/api/merge/godown-transfer', godownTransferMergeRoutes);

// Register cash payments merge routes
const cashPaymentsMergeRoutes = require('./routes/merge/cash-payments');
app.use('/api/merge/cash-payments', cashPaymentsMergeRoutes);

// Register cash receipts merge routes
const cashReceiptsMergeRoutes = require('./routes/merge/cash-receipts');
app.use('/api/merge/cash-receipts', cashReceiptsMergeRoutes);

const purchasesMergeRoutes = require('./routes/merge/purchases');
app.use('/api/merge/purchases', purchasesMergeRoutes);

// Register items merge routes
const itemsMergeRoutes = require('./routes/merge/items');
app.use('/api/merge/items', itemsMergeRoutes);

const itemMapRoutes = require('./routes/itemmap');
app.use('/api', itemMapRoutes);

const approvalRoutes = require('./routes/approval');
app.use('/api', approvalRoutes);

const attendanceRoutes = require('./routes/attendance');
app.use(attendanceRoutes);

// Salary requests, bank accounts and payouts
const salaryRoutes = require('./routes/salary');
app.use(salaryRoutes);

// AI proxy routes (Gemini key stays on server)
const aiRoutes = require('./routes/ai');
app.use('/api/ai', aiRoutes);

// Activity log routes
const activityRoutes = require('./routes/activity');
app.use('/api/activity', activityRoutes);

// App Routes has been moved up

// Endpoint to get data from CMPL.DBF and return as JSON
app.get('/cmpl', getCmplData);

app.get('/', (req, res) => {
  res.redirect('/account-master');
});

app.get('/admin', async (req, res) => {
  let firms = await getDbfData(path.join(__dirname, '..', '..', 'FIRM', 'FIRM.DBF'));
  res.render('pages/admin/admin', { firm: firms });
});

app.post('/addUser', async (req, res) => {
  const { name, number, perms, routes, password, powers, subgroup } = req.body;
  console.log('Adding user', number, perms, routes, powers, password, subgroup);
  let users = await fsAsync.readFile('./db/users.json');
  users = JSON.parse(users);
  if (users.find((user) => user.username === number)) {
    const user = users.find((user) => user.username === number);
    user.type = perms;
    user.name = name;
    user.routes = routes;
    user.password = password;
    user.powers = powers;
    fsAsync.writeFile('./db/users.json', JSON.stringify(users, null, 2));
    res.redirect('/admin');
    return;
  } else {
    const user = {
      id: users.length + 1,
      name: name,
      username: number,
      password: password,
      routeAccess: perms,
      powers: powers,
    };
    users.push(user);
    fsAsync.writeFile('./db/users.json', JSON.stringify(users, null, 2));
    res.redirect('/admin');
  }
});

app.get('/json/users', (req, res) => {
  const users = require('./db/users.json');
  res.send(users);
});

app.get('/users', (req, res) => {
  const users = require('./db/users.json');
  res.send(users);
});

app.get('/users', (req, res) => {
  const users = require('./db/users.json');
  res.send(users);
});
const dbfRoutes = require('./routes/get/db');
app.use(dbfRoutes);

const editRoutes = require('./routes/get/edit');
app.use(editRoutes);

const formRoutes = require('./routes/get/form');
app.use(formRoutes);

// Update Account Master (existing parties; web app only, never writes CMPL.dbf).
// Before postRoutes so its catch-all POST /:formType doesn't see these paths.
app.use(require('./routes/accountUpdates'));

const postRoutes = require('./routes/post');
app.use(postRoutes);

// Add purchases merge route
app.use(purchasesMergeRoutes);

// Add this route to handle favicon requests
app.get('/favicon.ico', (req, res) => {
  res.status(204).end(); // Send "No Content" response for favicon requests
});

const { acmeChallengeMiddleware, initAutoSslRenewal } = require('./utils/sslRenewal');

// Initialize server â€” supports both HTTP (:80) and HTTPS (:443)
const initServer = () => {
  const SSL_KEY_PATH = process.env.SSL_KEY_PATH || path.join(__dirname, 'certs', 'privkey.pem');
  const SSL_CERT_PATH = process.env.SSL_CERT_PATH || path.join(__dirname, 'certs', 'fullchain.pem');

  const certsExist = fsSync.existsSync(SSL_KEY_PATH) && fsSync.existsSync(SSL_CERT_PATH);

  if (certsExist) {
    // â”€â”€ HTTPS server on :443 â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const sslOptions = {
      key: fsSync.readFileSync(SSL_KEY_PATH),
      cert: fsSync.readFileSync(SSL_CERT_PATH),
    };
    const httpsServer = https.createServer(sslOptions, app);
    // Node closes idle keep-alive connections after 5s by default. Clients that pool connections
    // (Alexa reuses one between turns of a conversation) then send on a socket the server has
    // already closed, and the request is lost before it reaches Express. Keep idle sockets open
    // longer than such clients do.
    httpsServer.keepAliveTimeout = 65 * 1000;
    httpsServer.headersTimeout = 66 * 1000; // must exceed keepAliveTimeout
    // Node aborts any request still running after 5 min by default. DBF syncs (invoicing scans all of
    // CASH.DBF) can take 4-17 min under load; when cut off, the browser shows "Failed to fetch" while the sync keeps
    // running server-side, so users retry and customers get duplicate WhatsApp invoices.
    httpsServer.requestTimeout = 30 * 60 * 1000;
    httpsServer.listen(443, '0.0.0.0', () => {
      console.log('HTTPS server running on port 443');
      // Initialize automated background SSL renewal (checks every 12h, hot-reloads TLS context)
      initAutoSslRenewal(httpsServer);
    });
    httpsServer.on('upgrade', (req, socket, head) => {
      const host = (req.headers.host || '').replace(/:\d+$/, '');
      if (host === 'api.adcancel.online') darksideProxy.ws(req, socket, head);
    });
    httpsServer.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error('[ERROR] Port 443 already in use. Waiting for pm2 to retry...');
        process.exit(1); // clean exit so pm2 restarts once port is free
      } else throw err;
    });

    // â”€â”€ HTTP server on :80 â€” redirect everything to HTTPS â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const redirectApp = express();
    redirectApp.use(acmeChallengeMiddleware);
    redirectApp.use((req, res) => {
      const host = (req.headers.host || '').replace(/:\d+$/, '');
      // Cloudflare Flexible SSL sends HTTP to port 80 - proxy api.adcancel.online instead of redirecting
      if (host === 'api.adcancel.online') {
        console.log('[DarksideProxy:80] -> ' + req.method + ' ' + req.url);
        return darksideProxy.web(req, res);
      }
      res.redirect(301, `https://${host || 'server.ekta-enterprises.com'}${req.url}`);
    });
    const httpServer = http.createServer(redirectApp);
    httpServer.on('upgrade', (req, socket, head) => {
      const host = (req.headers.host || '').replace(/:\d+$/, '');
      if (host === 'api.adcancel.online') darksideProxy.ws(req, socket, head);
    });
    httpServer.listen(80, '0.0.0.0', () => {
      console.log('HTTP server running on port 80 (redirecting to HTTPS)');
    });
    httpServer.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error('[ERROR] Port 80 already in use. Waiting for pm2 to retry...');
        process.exit(1);
      } else throw err;
    });
  } else {
    // â”€â”€ Fallback: HTTP-only on configured PORT (certs not found) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const PORT = process.env.PORT || 8000;
    console.warn(`[WARN] SSL certificates not found. Running HTTP-only on port ${PORT}.`);
    console.warn(`       Looked for key:  ${SSL_KEY_PATH}`);
    console.warn(`       Looked for cert: ${SSL_CERT_PATH}`);
    const httpFallback = http.createServer(app);
    httpFallback.requestTimeout = 30 * 60 * 1000; // see httpsServer.requestTimeout above
    httpFallback.listen(PORT, '0.0.0.0', () => {
      console.log(`HTTP server running on port ${PORT}`);
    });
    httpFallback.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[ERROR] Port ${PORT} already in use. Waiting for pm2 to retry...`);
        process.exit(1);
      } else if (err.code === 'EACCES') {
        console.error(`[ERROR] Permission denied for port ${PORT}. Try a different port (>= 1024).`);
        process.exit(1);
      } else throw err;
    });
  }
};

initServer();

require('./routes/watcher');



