const session = require('express-session');
const { pool, getDatabaseState } = require('./db');

class PgSessionStore extends session.Store {
  constructor(options = {}) {
    super();
    this.ttlMs = Number(options.ttlMs) || 24 * 60 * 60 * 1000;
    this.fallback = new Map();
    this.cleanupTimer = setInterval(() => this.prune(), 15 * 60 * 1000);
    if (this.cleanupTimer.unref) this.cleanupTimer.unref();
  }

  _expireDate(sess) {
    if (sess && sess.cookie && sess.cookie.expires) {
      const dt = new Date(sess.cookie.expires);
      if (!Number.isNaN(dt.getTime())) return dt;
    }
    const maxAge = sess && sess.cookie && Number(sess.cookie.maxAge);
    return new Date(Date.now() + (maxAge > 0 ? maxAge : this.ttlMs));
  }

  get(sid, cb) {
    if (!getDatabaseState().ready) {
      const entry = this.fallback.get(sid);
      if (!entry) return cb(null, null);
      if (entry.expire <= Date.now()) {
        this.fallback.delete(sid);
        return cb(null, null);
      }
      return cb(null, entry.sess);
    }
    pool.query('SELECT sess FROM user_sessions WHERE sid=$1 AND expire > NOW() LIMIT 1', [sid])
      .then(r => {
        if (!r.rows.length) {
          const mem = this.fallback.get(sid);
          if (mem && mem.expire > Date.now()) return cb(null, mem.sess);
          return cb(null, null);
        }
        const sess = typeof r.rows[0].sess === 'string' ? JSON.parse(r.rows[0].sess) : r.rows[0].sess;
        cb(null, sess);
      })
      .catch(() => {
        const mem = this.fallback.get(sid);
        cb(null, mem && mem.expire > Date.now() ? mem.sess : null);
      });
  }

  set(sid, sess, cb = () => {}) {
    const expire = this._expireDate(sess);
    this.fallback.set(sid, { sess, expire: expire.getTime() });
    if (!getDatabaseState().ready) return cb(null);
    pool.query(
      `INSERT INTO user_sessions (sid, sess, expire)
       VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expire = EXCLUDED.expire`,
      [sid, JSON.stringify(sess), expire]
    )
      .then(() => cb(null))
      .catch(() => cb(null));
  }

  touch(sid, sess, cb = () => {}) {
    const expire = this._expireDate(sess);
    const mem = this.fallback.get(sid);
    if (mem) mem.expire = expire.getTime();
    if (!getDatabaseState().ready) return cb(null);
    pool.query('UPDATE user_sessions SET expire=$1 WHERE sid=$2', [expire, sid])
      .then(() => cb(null))
      .catch(() => cb(null));
  }

  destroy(sid, cb = () => {}) {
    this.fallback.delete(sid);
    if (!getDatabaseState().ready) return cb(null);
    pool.query('DELETE FROM user_sessions WHERE sid=$1', [sid])
      .then(() => cb(null))
      .catch(() => cb(null));
  }

  prune() {
    const now = Date.now();
    for (const [k, v] of this.fallback.entries()) {
      if (v.expire <= now) this.fallback.delete(k);
    }
    if (!getDatabaseState().ready) return;
    pool.query('DELETE FROM user_sessions WHERE expire <= NOW()').catch(() => {});
  }

  close() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }
}

module.exports = { PgSessionStore };
