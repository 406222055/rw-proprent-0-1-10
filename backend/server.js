import http from 'node:http';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuditLogger, LOG_TYPES } from './audit-log.js';
import { AuthManager, ROLES, ROLE_LABELS } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const frontendRoot = path.join(projectRoot, 'frontend');
const dataFile = path.join(__dirname, 'data.json');
const port = Number(process.env.PORT || 4321);

class FileSerialQueue {
  constructor() {
    this._chain = Promise.resolve();
  }
  run(task) {
    return new Promise((resolve, reject) => {
      this._chain = this._chain
        .then(() => task())
        .then(resolve, reject);
    });
  }
}
const serialQueue = new FileSerialQueue();
const serialRead = () => serialQueue.run(() => readFile(dataFile, 'utf8').then((t) => JSON.parse(t)));
const serialWrite = (store) => serialQueue.run(() => writeFile(dataFile, `${JSON.stringify(store, null, 2)}\n`, 'utf8'));

const serialReadFn = () => serialRead();
const serialWriteFn = (_, store) => serialWrite(store);
const auditLogger = new AuditLogger(dataFile, { readFn: serialReadFn, writeFn: serialWriteFn });
const authManager = new AuthManager(dataFile, { readFn: serialReadFn, writeFn: serialWriteFn });

function safeAuditLog(payload) {
  try {
    auditLogger.log(payload);
  } catch (err) {
    console.error('[safe-audit] 日志记录失败（不影响主流程）:', err?.message);
  }
}

const damageRatios = {
  none: 0,
  minor: 0.1,
  moderate: 0.35,
  severe: 0.7,
  lost: 1
};

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg'
};

async function readStore() {
  return serialRead();
}

async function writeStore(store) {
  return serialWrite(store);
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function badRequest(message, details = {}) {
  const error = new Error(message);
  error.statusCode = 400;
  error.details = details;
  return error;
}

function notFound(message) {
  const error = new Error(message);
  error.statusCode = 404;
  return error;
}

function makeId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function toNumber(value, fieldName) {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue) || numberValue < 0) {
    throw badRequest(`${fieldName} 必须是非负数字`);
  }
  return Math.round(numberValue);
}

function daysBetween(startDate, endDate) {
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    throw badRequest('租期日期不正确');
  }
  return Math.max(1, Math.floor((end - start) / 86400000) + 1);
}

function requireText(payload, fieldName) {
  const value = String(payload[fieldName] || '').trim();
  if (!value) {
    throw badRequest(`${fieldName} 不能为空`);
  }
  return value;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString('utf8');
  if (!body) {
    return {};
  }
  try {
    return JSON.parse(body);
  } catch {
    throw badRequest('请求体必须是 JSON');
  }
}

function enrichRental(rental, props) {
  return {
    ...rental,
    items: rental.items.map((item) => ({
      ...item,
      prop: props.find((prop) => prop.id === item.propId) || null
    }))
  };
}

function getSummary(store) {
  const activeRentals = store.rentals.filter((rental) => rental.status === 'rented');
  const returnedRentals = store.rentals.filter((rental) => rental.status === 'returned');
  const pendingCompensations = store.rentals
    .filter((rental) => rental.status === 'returned' && rental.compensationTotal > rental.paidTotal)
    .reduce((sum, rental) => sum + rental.compensationTotal - rental.paidTotal, 0);

  const scrappedCount = (store.props || []).filter((p) => p.status === 'scrapped').length;

  return {
    propCount: (store.props || []).length,
    scrappedCount,
    availableUnits: store.props.reduce((sum, prop) => sum + (prop.status === 'available' || prop.status === 'rented_out' ? prop.stockAvailable : 0), 0),
    activeRentalCount: activeRentals.length,
    returnedRentalCount: returnedRentals.length,
    rentReceivable: store.rentals.reduce((sum, rental) => sum + rental.rentTotal, 0),
    depositHeld: activeRentals.reduce((sum, rental) => sum + rental.depositTotal, 0),
    compensationReceivable: pendingCompensations
  };
}

function createProp(store, payload, session) {
  const prop = {
    id: makeId('prop'),
    code: requireText(payload, 'code'),
    name: requireText(payload, 'name'),
    category: requireText(payload, 'category'),
    replacementValue: toNumber(payload.replacementValue, 'replacementValue'),
    dailyRate: toNumber(payload.dailyRate, 'dailyRate'),
    deposit: toNumber(payload.deposit, 'deposit'),
    stockTotal: toNumber(payload.stockTotal, 'stockTotal'),
    stockAvailable: toNumber(payload.stockTotal, 'stockTotal'),
    conditionNote: String(payload.conditionNote || '').trim(),
    status: 'available',
    createdAt: new Date().toISOString()
  };

  if (store.props.some((item) => item.code === prop.code)) {
    throw badRequest('道具编号已存在');
  }
  if (prop.stockTotal <= 0) {
    throw badRequest('库存数量必须大于 0');
  }

  store.props.unshift(prop);

  auditLogger.appendToStore(store, {
    type: LOG_TYPES.PROP_INBOUND,
    operatorId: session.userId,
    operatorName: session.displayName,
    targetId: prop.id,
    targetType: 'prop',
    summary: `入库道具「${prop.name}」（${prop.code}），分类：${prop.category}，库存：${prop.stockTotal}，日租金：${prop.dailyRate}`,
    extra: { code: prop.code, category: prop.category, stockTotal: prop.stockTotal }
  });

  return prop;
}

function scrapProp(store, propId, payload, session) {
  const prop = store.props.find((item) => item.id === propId);
  if (!prop) {
    throw notFound('道具不存在');
  }
  if (prop.status === 'scrapped') {
    throw badRequest('该道具已报废');
  }
  if (prop.stockAvailable < prop.stockTotal) {
    throw badRequest('存在未归还的租借，无法报废，请先处理相关订单');
  }
  const reason = String(payload.reason || '').trim();
  if (!reason) {
    throw badRequest('请填写报废原因');
  }

  const oldStatus = prop.status;
  prop.status = 'scrapped';
  prop.stockAvailable = 0;
  prop.scrappedAt = new Date().toISOString();
  prop.scrapReason = reason;
  prop.scrappedBy = session.userId;

  auditLogger.appendToStore(store, {
    type: LOG_TYPES.PROP_SCRAP,
    operatorId: session.userId,
    operatorName: session.displayName,
    targetId: prop.id,
    targetType: 'prop',
    summary: `报废道具「${prop.name}」（${prop.code}），原因：${reason}`,
    extra: { code: prop.code, oldStatus, reason }
  });

  return prop;
}

function createRental(store, payload, session) {
  const days = daysBetween(payload.startDate, payload.endDate);
  const requestItems = Array.isArray(payload.items) ? payload.items : [];
  if (!requestItems.length) {
    throw badRequest('至少选择一个道具');
  }
  const rentalDraft = {
    id: makeId('rental'),
    orderNo: `RO${new Date().toISOString().slice(0, 10).replaceAll('-', '')}${String(store.rentals.length + 1).padStart(3, '0')}`,
    crewName: requireText(payload, 'crewName'),
    contactName: requireText(payload, 'contactName'),
    contactPhone: requireText(payload, 'contactPhone'),
    sceneName: requireText(payload, 'sceneName'),
    startDate: requireText(payload, 'startDate'),
    endDate: requireText(payload, 'endDate'),
    status: 'rented',
    rentTotal: 0,
    depositTotal: 0,
    compensationTotal: 0,
    paidTotal: 0,
    note: String(payload.note || '').trim(),
    createdAt: new Date().toISOString(),
    returnedAt: null,
    items: []
  };
  const validatedEntries = [];
  for (const requestItem of requestItems) {
    const prop = store.props.find((item) => item.id === requestItem.propId);
    if (!prop) {
      throw notFound('道具不存在');
    }
    if (prop.status === 'scrapped') {
      throw badRequest(`道具「${prop.name}」已报废，无法租借`);
    }
    const quantity = toNumber(requestItem.quantity, 'quantity');
    if (quantity <= 0) {
      throw badRequest('租借数量必须大于 0');
    }
    if (prop.stockAvailable < quantity) {
      throw badRequest(`${prop.name} 可租库存不足`, { propId: prop.id });
    }
    const rentAmount = prop.dailyRate * quantity * days;
    const depositAmount = prop.deposit * quantity;
    validatedEntries.push({
      prop, quantity, rentAmount, depositAmount,
      itemId: makeId('item'), days
    });
    rentalDraft.rentTotal += rentAmount;
    rentalDraft.depositTotal += depositAmount;
  }

  for (const { prop, quantity, rentAmount, depositAmount, itemId, days: d } of validatedEntries) {
    prop.stockAvailable -= quantity;
    prop.status = prop.stockAvailable > 0 ? 'available' : 'rented_out';
    rentalDraft.items.push({
      id: itemId,
      propId: prop.id,
      propName: prop.name,
      quantity,
      dailyRate: prop.dailyRate,
      deposit: prop.deposit,
      days: d,
      rentAmount,
      depositAmount,
      returnCondition: '',
      damageLevel: 'none',
      compensationAmount: 0
    });
  }

  store.rentals.unshift(rentalDraft);

  const itemSummary = rentalDraft.items.map((i) => `${i.propName}x${i.quantity}`).join('、');
  auditLogger.appendToStore(store, {
    type: LOG_TYPES.RENTAL_CREATE,
    operatorId: session.userId,
    operatorName: session.displayName,
    targetId: rentalDraft.id,
    targetType: 'rental',
    summary: `开单「${rentalDraft.orderNo}」，剧组：${rentalDraft.crewName}，场景：${rentalDraft.sceneName}，租期：${rentalDraft.startDate}~${rentalDraft.endDate}，道具：${itemSummary}，租金合计：${rentalDraft.rentTotal}，押金合计：${rentalDraft.depositTotal}`,
    extra: { orderNo: rentalDraft.orderNo, crewName: rentalDraft.crewName, rentTotal: rentalDraft.rentTotal, depositTotal: rentalDraft.depositTotal }
  });

  return rentalDraft;
}

function returnRental(store, rentalId, payload, session) {
  const rental = store.rentals.find((item) => item.id === rentalId);
  if (!rental) {
    throw notFound('租赁单不存在');
  }
  if (rental.status !== 'rented') {
    throw badRequest('只有租借中的订单可以归还');
  }
  const returns = Array.isArray(payload.items) ? payload.items : [];
  const paidTotal = toNumber(payload.paidTotal || 0, 'paidTotal');

  const draftItems = [];
  let compensationTotal = 0;
  for (const item of rental.items) {
    const prop = store.props.find((current) => current.id === item.propId);
    const input = returns.find((current) => current.itemId === item.id) || {};
    const damageLevel = damageRatios[input.damageLevel] === undefined ? 'none' : input.damageLevel;
    const baseValue = prop?.replacementValue || item.deposit;
    const compensationAmount = Math.min(
      item.depositAmount,
      Math.round(baseValue * item.quantity * damageRatios[damageLevel])
    );
    compensationTotal += compensationAmount;
    draftItems.push({
      ...item,
      damageLevel,
      compensationAmount,
      returnCondition: String(input.returnCondition || '').trim(),
      _prop: prop,
      _returnCondition: String(input.returnCondition || '').trim()
    });
  }

  for (const d of draftItems) {
    const prop = d._prop;
    if (prop) {
      prop.stockAvailable += d.quantity;
      prop.stockAvailable = Math.min(prop.stockAvailable, prop.stockTotal);
      prop.status = prop.stockAvailable > 0 ? 'available' : 'rented_out';
      if (d._returnCondition) {
        prop.conditionNote = d._returnCondition;
      }
    }
  }
  rental.items = draftItems.map(({ _prop, _returnCondition, ...rest }) => rest);
  rental.status = 'returned';
  rental.compensationTotal = compensationTotal;
  rental.paidTotal = paidTotal;
  rental.returnedAt = new Date().toISOString();

  const damageSummary = rental.items
    .filter((i) => i.damageLevel !== 'none')
    .map((i) => `${i.propName}[${i.damageLevel}]赔付${i.compensationAmount}`)
    .join('、') || '无损耗';
  auditLogger.appendToStore(store, {
    type: LOG_TYPES.RENTAL_RETURN,
    operatorId: session.userId,
    operatorName: session.displayName,
    targetId: rental.id,
    targetType: 'rental',
    summary: `归还确认「${rental.orderNo}」，剧组：${rental.crewName}，赔付合计：${compensationTotal}，已收：${rental.paidTotal}，损耗情况：${damageSummary}`,
    extra: { orderNo: rental.orderNo, compensationTotal, paidTotal: rental.paidTotal }
  });

  return rental;
}

async function handleApi(req, res, pathname) {
  const method = req.method || 'GET';
  const publicPaths = ['/api/health', '/api/auth/login', '/api/auth/types', '/api/audit/types'];

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, name: 'rw-proprent' });
  }
  if (method === 'GET' && pathname === '/api/auth/types') {
    return sendJson(res, 200, { roles: authManager.getRoles() });
  }
  if (method === 'GET' && pathname === '/api/audit/types') {
    return sendJson(res, 200, { types: auditLogger.getTypes() });
  }
  if (method === 'POST' && pathname === '/api/auth/login') {
    try {
      const body = await readBody(req);
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      if (!username || !password) {
        throw badRequest('用户名和密码不能为空');
      }
      const session = await authManager.login(username, password, auditLogger);
      return sendJson(res, 200, session);
    } catch (err) {
      const statusCode = err.statusCode || 400;
      return sendJson(res, statusCode, { message: err.message || '登录失败' });
    }
  }

  const session = authManager.requireAuth(req);
  const store = await readStore();

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const authHeader = req.headers?.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    auditLogger.appendToStore(store, {
      type: LOG_TYPES.USER_LOGOUT,
      operatorId: session.userId,
      operatorName: session.displayName,
      targetId: session.userId,
      targetType: 'user',
      summary: `用户「${session.displayName}」登出系统`
    });
    try {
      await writeStore(store);
    } catch (_) {}
    authManager.logout(token);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'GET' && pathname === '/api/auth/me') {
    return sendJson(res, 200, session);
  }

  if (method === 'GET' && pathname === '/api/auth/users') {
    authManager.requirePermission(session, 'user:manage');
    const users = await authManager.getUsers();
    return sendJson(res, 200, users);
  }

  const userRoleMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)\/role$/);
  if (method === 'PATCH' && userRoleMatch) {
    authManager.requirePermission(session, 'user:manage');
    const body = await readBody(req);
    const targetUserId = userRoleMatch[1];
    const newRole = String(body.role || '').trim();
    const result = await authManager.changeUserRole(
      session.userId,
      targetUserId,
      newRole,
      auditLogger,
      session.displayName
    );
    return sendJson(res, 200, result);
  }

  if (method === 'GET' && pathname === '/api/summary') {
    return sendJson(res, 200, getSummary(store));
  }
  if (method === 'GET' && pathname === '/api/props') {
    return sendJson(res, 200, store.props);
  }
  if (method === 'POST' && pathname === '/api/props') {
    authManager.requirePermission(session, 'prop:create');
    const prop = createProp(store, await readBody(req), session);
    await writeStore(store);
    return sendJson(res, 201, prop);
  }

  const scrapMatch = pathname.match(/^\/api\/props\/([^/]+)\/scrap$/);
  if (method === 'POST' && scrapMatch) {
    authManager.requirePermission(session, 'prop:scrap');
    const prop = scrapProp(store, scrapMatch[1], await readBody(req), session);
    await writeStore(store);
    return sendJson(res, 200, prop);
  }

  if (method === 'GET' && pathname === '/api/rentals') {
    return sendJson(res, 200, store.rentals.map((rental) => enrichRental(rental, store.props)));
  }
  if (method === 'POST' && pathname === '/api/rentals') {
    authManager.requirePermission(session, 'rental:create');
    const rental = createRental(store, await readBody(req), session);
    await writeStore(store);
    return sendJson(res, 201, enrichRental(rental, store.props));
  }

  const returnMatch = pathname.match(/^\/api\/rentals\/([^/]+)\/return$/);
  if (method === 'POST' && returnMatch) {
    authManager.requirePermission(session, 'rental:return');
    const rental = returnRental(store, returnMatch[1], await readBody(req), session);
    await writeStore(store);
    return sendJson(res, 200, enrichRental(rental, store.props));
  }

  if (method === 'GET' && pathname.startsWith('/api/audit/logs')) {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const params = {
      type: url.searchParams.get('type') || null,
      operatorId: url.searchParams.get('operatorId') || null,
      startTime: url.searchParams.get('startTime') || null,
      endTime: url.searchParams.get('endTime') || null,
      isAdmin: authManager.isAdmin(session),
      currentOperatorId: session.userId
    };
    if (authManager.isAdmin(session)) {
      authManager.requirePermission(session, 'audit:view_all');
    } else {
      authManager.requirePermission(session, 'audit:view_own');
    }
    const result = await auditLogger.query(params);
    return sendJson(res, 200, result);
  }

  throw notFound('接口不存在');
}

async function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.normalize(path.join(frontendRoot, safePath));
  if (!filePath.startsWith(frontendRoot)) {
    throw notFound('文件不存在');
  }

  const info = await stat(filePath).catch(() => null);
  if (!info || !info.isFile()) {
    throw notFound('文件不存在');
  }

  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
  createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url.pathname);
      return;
    }
    await serveStatic(req, res, decodeURIComponent(url.pathname));
  } catch (error) {
    const statusCode = error.statusCode || 500;
    sendJson(res, statusCode, {
      message: error.message || '服务异常',
      details: error.details || undefined
    });
  }
});

async function bootstrap() {
  try {
    await authManager.ensureData();
  } catch (err) {
    console.error('[bootstrap] 初始化用户数据失败:', err?.message);
  }
  auditLogger.installExitHooks();
  server.listen(port, () => {
    console.log(`rw-proprent is running at http://localhost:${port}`);
    console.log('  管理员账号: admin / admin123');
    console.log('  操作员账号: operator / operator123');
  });
}

bootstrap();
