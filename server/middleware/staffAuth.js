/**
 * Login and permission checks for staff (admin dashboard) routes that are
 * mounted before the global login middleware in app.js.
 *
 *   requireStaff()                      any logged-in staff user
 *   requireStaff('Admin')               admins only
 *   requireStaff('Invoicing', 'Reports') admins, or staff with one of these
 */
const fs = require('fs').promises;
const path = require('path');
const jwt = require('jsonwebtoken');

const USERS_FILE = path.join(__dirname, '..', 'db', 'users.json');
const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-here';

const bearerToken = (req) => {
  const auth = req.headers.authorization || '';
  return auth.startsWith('Bearer ') ? auth.slice(7) : null;
};

/** Staff user for a dashboard token, or null if the token or user is not valid. */
const staffFromToken = async (token) => {
  let decoded;
  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch (_) {
    return null;
  }
  const users = JSON.parse(await fs.readFile(USERS_FILE, 'utf8'));
  return users.find((u) => u.id === decoded.userId) || null;
};

/** Admins can do everything; an empty list means any staff user is allowed. */
const hasAnyAccess = (user, allowed) => {
  const access = Array.isArray(user.routeAccess) ? user.routeAccess : [];
  return !allowed.length || access.includes('Admin') || allowed.some((a) => access.includes(a));
};

const requireStaff = (...allowed) => async (req, res, next) => {
  try {
    const token = bearerToken(req);
    const user = token && await staffFromToken(token);
    if (!user) return res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
    if (!hasAnyAccess(user, allowed)) return res.status(403).json({ error: 'Forbidden', message: 'You do not have access to this' });
    req.user = user;
  } catch (err) {
    console.error('[requireStaff] auth check failed:', err.message);
    return res.status(500).json({ error: 'Auth check failed' });
  }
  next();
};

module.exports = { requireStaff, staffFromToken, hasAnyAccess, bearerToken };
