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
    this._exitHookInstalled = false;
    this._maxFlushRetries = 3;
    this._flushIntervalMs = 200;
    this._flushTimer = null;
    this._startFlushTimer();
  }

  _startFlushTimer() {
    if (this._flushTimer) return;
    this._flushTimer = setInterval(() => {
      if (this.queue.length > 0 && !this.isFlushing) {
        this.flush().catch((err) => {
          console.error('[audit-log] 定时 flush 失败:', err?.message || err);
        });
      }
    }, this._flushIntervalMs);
    if (typeof this._flushTimer.unref === 'function') {
      this._flushTimer.unref();
    }
  }

  _buildEntry({ type, operatorId, operatorName, summary, targetId = null, targetType = null, extra = {} }) {
    if (!LOG_TYPES[type.toUpperCase?.()] && !Object.values(LOG_TYPES).includes(type)) {
      console.warn('[audit-log] 未知日志类型:', type);
    }
    return {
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
  }

  appendToStore(store, payload) {
    try {
      if (!store || typeof store !== 'object') {
        return null;
      }
      const entry = this._buildEntry(payload);
      if (!Array.isArray(store.auditLogs)) {
        store.auditLogs = [];
      }
      store.auditLogs.unshift(entry);
      return entry.id;
    } catch (err) {
      console.error('[audit-log] appendToStore 失败（不影响主流程），回退到异步队列:', err?.message);
      try { this.log(payload); } catch (_) {}
      return null;
    }
  }

  log(payload) {
    try {
      const entry = this._buildEntry(payload);
      this.queue.push(entry);
      this.scheduleFlush();
      return entry.id;
    } catch (err) {
      console.error('[audit-log] log 入队失败（不影响主流程）:', err?.message);
      return null;
    }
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

  async forceFlush() {
    let retries = 0;
    while (this.queue.length > 0 && retries < this._maxFlushRetries) {
      if (!this.isFlushing) {
        await this.flush();
      } else {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      retries++;
    }
    if (this._flushTimer) {
      clearInterval(this._flushTimer);
      this._flushTimer = null;
    }
    if (this.queue.length > 0) {
      console.error(`[audit-log] forceFlush 结束后仍有 ${this.queue.length} 条日志未写入（已重试 ${retries} 次）`);
      return false;
    }
    return true;
  }

  installExitHooks() {
    if (this._exitHookInstalled) return;
    this._exitHookInstalled = true;
    const handle = async (signal) => {
      try {
        console.log(`[audit-log] 收到 ${signal}，强制排空日志队列（剩余 ${this.queue.length} 条）...`);
        const ok = await this.forceFlush();
        if (ok && this.queue.length === 0) {
          console.log('[audit-log] 日志队列已全部持久化');
        }
      } catch (e) {
        console.error('[audit-log] 退出时 forceFlush 异常:', e?.message);
      }
      process.exit(0);
    };
    process.on('beforeExit', async () => {
      if (this.queue.length > 0) {
        try {
          await this.forceFlush();
        } catch (_) {}
      }
    });
    process.on('SIGINT', () => handle('SIGINT'));
    process.on('SIGTERM', () => handle('SIGTERM'));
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
