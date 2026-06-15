import { readFile, writeFile } from 'node:fs/promises';

const LOG_TYPES = {
  PROP_INBOUND: 'prop_inbound',
  RENTAL_CREATE: 'rental_create',
  RENTAL_RETURN: 'rental_return',
  PROP_SCRAP: 'prop_scrap',
  PERMISSION_CHANGE: 'permission_change',
  USER_LOGIN: 'user_login',
  USER_LOGOUT: 'user_logout'
};

const LOG_TYPE_LABELS = {
  prop_inbound: '道具入库',
  rental_create: '租赁开单',
  rental_return: '归还赔付确认',
  prop_scrap: '道具报废',
  permission_change: '权限变更',
  user_login: '用户登录',
  user_logout: '用户登出'
};

class AuditLogger {
  constructor(dataFilePath, options = {}) {
    this.dataFilePath = dataFilePath;
    this.readFn = options.readFn || ((fp) => readFile(fp, 'utf8').then((t) => JSON.parse(t)));
    this.writeFn = options.writeFn || ((fp, data) => writeFile(fp, `${JSON.stringify(data, null, 2)}\n`, 'utf8'));
    this.queue = [];
    this.isFlushing = false;
    this.pendingFlush = null;
  }

  log({ type, operatorId, operatorName, summary, targetId = null, targetType = null, extra = {} }) {
    if (!LOG_TYPES[type.toUpperCase?.()] && !Object.values(LOG_TYPES).includes(type)) {
      console.warn('[audit-log] 未知日志类型:', type);
    }
    const entry = {
      id: `log-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      type: type,
      typeLabel: LOG_TYPE_LABELS[type] || type,
      operatorId: operatorId || 'system',
      operatorName: operatorName || '系统',
      summary: summary || '',
      targetId,
      targetType,
      extra,
      createdAt: new Date().toISOString()
    };
    this.queue.push(entry);
    this.scheduleFlush();
    return entry.id;
  }

  scheduleFlush() {
    if (this.pendingFlush) return;
    this.pendingFlush = Promise.resolve().then(() => {
      this.pendingFlush = null;
      this.flush().catch((err) => {
        console.error('[audit-log] flush 失败:', err?.message || err);
      });
    });
  }

  async flush() {
    if (this.isFlushing || this.queue.length === 0) return;
    this.isFlushing = true;
    const batch = this.queue.splice(0, this.queue.length);
    try {
      const store = await this.readFn(this.dataFilePath);
      if (!Array.isArray(store.auditLogs)) {
        store.auditLogs = [];
      }
      store.auditLogs.unshift(...batch);
      await this.writeFn(this.dataFilePath, store);
    } catch (err) {
      this.queue.unshift(...batch);
      console.error('[audit-log] 持久化失败，已回滚到队列:', err?.message || err);
    } finally {
      this.isFlushing = false;
      if (this.queue.length > 0) {
        this.scheduleFlush();
      }
    }
  }

  async query({ operatorId = null, type = null, startTime = null, endTime = null, isAdmin = false, currentOperatorId = null, limit = 500 }) {
    try {
      const store = await this.readFn(this.dataFilePath);
      let list = Array.isArray(store.auditLogs) ? [...store.auditLogs] : [];
      if (!isAdmin && currentOperatorId) {
        list = list.filter((item) => item.operatorId === currentOperatorId);
      }
      if (operatorId) {
        list = list.filter((item) => item.operatorId === operatorId);
      }
      if (type) {
        list = list.filter((item) => item.type === type);
      }
      if (startTime) {
        const startMs = new Date(startTime).getTime();
        list = list.filter((item) => new Date(item.createdAt).getTime() >= startMs);
      }
      if (endTime) {
        const endMs = new Date(endTime).getTime() + 86400000;
        list = list.filter((item) => new Date(item.createdAt).getTime() < endMs);
      }
      if (limit && limit > 0) {
        list = list.slice(0, limit);
      }
      return { list, total: list.length };
    } catch (e) {
      return { list: [], total: 0 };
    }
  }

  getTypes() {
    return Object.entries(LOG_TYPE_LABELS).map(([value, label]) => ({ value, label }));
  }
}

export { AuditLogger, LOG_TYPES, LOG_TYPE_LABELS };
