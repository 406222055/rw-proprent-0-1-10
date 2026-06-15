import { readFile, writeFile } from 'node:fs/promises';
import { createHmac, randomBytes, scryptSync } from 'node:crypto';

const APP_PASSWORD_PEPPER = 'rw-proprent::v1::pepper::secure-key';

const ROLES = {
  ADMIN: 'admin',
  OPERATOR: 'operator'
};

const ROLE_LABELS = {
  admin: '管理员',
  operator: '操作员'
};

const PERMISSIONS = {
  admin: ['prop:create', 'prop:scrap', 'rental:create', 'rental:return', 'audit:view_all', 'user:manage'],
  operator: ['prop:create', 'rental:create', 'rental:return', 'audit:view_own']
};

function _appendAuditLog(store, auditLogger, payload) {
  if (!auditLogger || typeof auditLogger.appendToStore !== 'function') return null;
  try {
    return auditLogger.appendToStore(store, payload);
  } catch (_) {
    return null;
  }
}

class AuthManager {
  constructor(dataFilePath, options = {}) {
    this.dataFilePath = dataFilePath;
    this.readFn = options.readFn || ((fp) => readFile(fp, 'utf8').then((t) => JSON.parse(t)));
    this.writeFn = options.writeFn || ((fp, data) => writeFile(fp, `${JSON.stringify(data, null, 2)}\n`, 'utf8'));
    this.sessions = new Map();
    this.tokenSecret = randomBytes(32).toString('hex');
  }

  hashPassword(password, salt = null) {
    const actualSalt = salt || randomBytes(16).toString('hex');
    const material = `${APP_PASSWORD_PEPPER}::${actualSalt}::${password}::${actualSalt.length}`;
    const hash = scryptSync(material, APP_PASSWORD_PEPPER, 32).toString('hex');
    return { salt: actualSalt, hash };
  }

  verifyPassword(password, salt, expectedHash) {
    const { hash } = this.hashPassword(password, salt);
    return hash === expectedHash;
  }

  generateToken(userId) {
    const payload = `${userId}.${Date.now()}.${randomBytes(8).toString('hex')}`;
    const signature = createHmac('sha256', this.tokenSecret).update(payload).digest('hex');
    return `${payload}.${signature}`;
  }

  verifyToken(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 4) return null;
    const [userId, ts, nonce, signature] = parts;
    const payload = `${userId}.${ts}.${nonce}`;
    const expected = createHmac('sha256', this.tokenSecret).update(payload).digest('hex');
    if (signature !== expected) return null;
    const session = this.sessions.get(token);
    if (!session) return null;
    return session;
  }

  async ensureData(auditLogger = null) {
    const store = await this.readFn(this.dataFilePath);
    if (!Array.isArray(store.users) || store.users.length === 0) {
      const adminSalt = randomBytes(16).toString('hex');
      const adminHash = this.hashPassword('admin123', adminSalt);
      const opSalt = randomBytes(16).toString('hex');
      const opHash = this.hashPassword('operator123', opSalt);
      store.users = [
        {
          id: 'user-admin-01',
          username: 'admin',
          displayName: '系统管理员',
          role: ROLES.ADMIN,
          passwordSalt: adminHash.salt,
          passwordHash: adminHash.hash,
          createdAt: new Date().toISOString()
        },
        {
          id: 'user-operator-01',
          username: 'operator',
          displayName: '前台操作员',
          role: ROLES.OPERATOR,
          passwordSalt: opHash.salt,
          passwordHash: opHash.hash,
          createdAt: new Date().toISOString()
        }
      ];
      await this.writeFn(this.dataFilePath, store);
    }
    return store;
  }

  async getUsers() {
    const store = await this.readFn(this.dataFilePath);
    const users = Array.isArray(store.users) ? store.users : [];
    return users.map(({ passwordHash, passwordSalt, ...safe }) => safe);
  }

  async login(username, password, auditLogger = null) {
    await this.ensureData();
    const store = await this.readFn(this.dataFilePath);
    const users = Array.isArray(store.users) ? store.users : [];
    const user = users.find((u) => u.username === String(username || '').trim());
    if (!user) {
      throw new Error('用户名或密码错误');
    }
    if (!this.verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      throw new Error('用户名或密码错误');
    }
    const token = this.generateToken(user.id);
    const session = {
      token,
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      roleLabel: ROLE_LABELS[user.role] || user.role,
      permissions: PERMISSIONS[user.role] || [],
      loginAt: new Date().toISOString()
    };
    const logPayload = {
      type: 'user_login',
      operatorId: user.id,
      operatorName: user.displayName,
      targetId: user.id,
      targetType: 'user',
      summary: `用户「${user.displayName}」登录系统`
    };
    let persistedSync = false;
    try {
      _appendAuditLog(store, auditLogger, logPayload);
      await this.writeFn(this.dataFilePath, store);
      persistedSync = true;
    } catch (err) {
      console.warn('[auth] login 同步日志写入失败，降级为异步队列:', err?.message);
      try { auditLogger?.log(logPayload); } catch (_) {}
    }
    if (persistedSync) {
      this.sessions.set(token, session);
      return session;
    }
    this.sessions.set(token, session);
    return session;
  }

  logout(token) {
    if (token) {
      this.sessions.delete(token);
    }
  }

  authenticateRequest(req) {
    const authHeader = req.headers?.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return null;
    return this.verifyToken(token);
  }

  requireAuth(req) {
    const session = this.authenticateRequest(req);
    if (!session) {
      const err = new Error('未登录或登录已过期');
      err.statusCode = 401;
      throw err;
    }
    return session;
  }

  requirePermission(session, permission) {
    if (!session || !session.permissions.includes(permission)) {
      const err = new Error('权限不足');
      err.statusCode = 403;
      throw err;
    }
    return true;
  }

  isAdmin(session) {
    return session?.role === ROLES.ADMIN;
  }

  async changeUserRole(currentUserId, targetUserId, newRole, auditLogger = null, operatorName = '') {
    if (!Object.values(ROLES).includes(newRole)) {
      throw new Error('无效的角色');
    }
    if (currentUserId === targetUserId) {
      throw new Error('不能修改自己的角色');
    }
    const store = await this.readFn(this.dataFilePath);
    const users = Array.isArray(store.users) ? store.users : [];
    const targetIndex = users.findIndex((u) => u.id === targetUserId);
    if (targetIndex === -1) {
      throw new Error('目标用户不存在');
    }
    const oldRole = users[targetIndex].role;
    users[targetIndex].role = newRole;
    users[targetIndex].updatedAt = new Date().toISOString();
    store.users = users;
    _appendAuditLog(store, auditLogger, {
      type: 'permission_change',
      operatorId: currentUserId,
      operatorName,
      targetId: targetUserId,
      targetType: 'user',
      summary: `将用户「${users[targetIndex].displayName}」角色从「${ROLE_LABELS[oldRole]}」变更为「${ROLE_LABELS[newRole]}」`
    });
    await this.writeFn(this.dataFilePath, store);
    const { passwordHash, passwordSalt, ...safe } = users[targetIndex];
    return safe;
  }

  getRoles() {
    return Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }));
  }
}

export { AuthManager, ROLES, ROLE_LABELS, PERMISSIONS };
