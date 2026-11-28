const crypto = require('crypto');

function ensureCsrfToken(req) {
  if (!req.session) return '';
  if (!req.session.csrfToken || typeof req.session.csrfToken !== 'string' || req.session.csrfToken.length < 32) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  return req.session.csrfToken;
}

function safeEqual(a, b) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function wantsJson(req) {
  const accept = String(req.get('accept') || '');
  const ctype = String(req.get('content-type') || '');
  return req.xhr || accept.includes('application/json') || ctype.includes('application/json') || req.path.startsWith('/api/');
}

function csrfProtection(req, res, next) {
  const token = ensureCsrfToken(req);
  res.locals.csrfToken = token;

  const method = String(req.method || 'GET').toUpperCase();
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return next();

  const provided =
    req.get('x-csrf-token') ||
    (req.body && req.body._csrf) ||
    (req.query && req.query._csrf) ||
    '';

  if (safeEqual(String(provided), token)) return next();

  if (wantsJson(req)) {
    return res.status(403).json({
      success: false,
      message: 'Security token expired or missing. Reload the page and try again.',
      error: 'Security token expired or missing. Reload the page and try again.'
    });
  }
  return res.status(403).send('Security token expired or missing. Please go back, refresh the page, and try again.');
}

module.exports = { csrfProtection, ensureCsrfToken, wantsJson };
