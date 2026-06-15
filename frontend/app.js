const TOKEN_KEY = 'proprent_token';
const SESSION_KEY = 'proprent_session';

const moneyFormatter = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
  maximumFractionDigits: 0
});

const damageLabels = {
  none: '无损',
  minor: '轻微磨损',
  moderate: '中度损坏',
  severe: '严重损坏',
  lost: '丢失'
};

const logTypeColors = {
  prop_inbound: 'success',
  rental_create: 'info',
  rental_return: 'warn',
  prop_scrap: 'danger',
  permission_change: 'warn',
  user_login: 'info',
  user_logout: 'muted'
};

let state = {
  props: [],
  rentals: [],
  summary: {},
  session: null,
  auditLogs: [],
  users: [],
  auditTypes: [],
  roles: [],
  filters: { type: '', operatorId: '', startTime: '', endTime: '' },
  currentScrapPropId: null
};

const api = {
  getToken() {
    return localStorage.getItem(TOKEN_KEY) || '';
  },
  setToken(token) {
    localStorage.setItem(TOKEN_KEY, token);
  },
  clearToken() {
    localStorage.removeItem(TOKEN_KEY);
  },
  getSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },
  setSession(s) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    state.session = s;
  },
  clearSession() {
    localStorage.removeItem(SESSION_KEY);
    state.session = null;
  },
  headers() {
    const token = this.getToken();
    return token ? {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`
    } : { 'Content-Type': 'application/json' };
  },
  async get(path) {
    const response = await fetch(path, { headers: this.headers() });
    return parseResponse(response);
  },
  async post(path, payload) {
    const token = this.getToken();
    const response = await fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
      },
      body: JSON.stringify(payload)
    });
    return parseResponse(response);
  },
  async patch(path, payload) {
    const token = this.getToken();
    const response = await fetch(path, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
      },
      body: JSON.stringify(payload)
    });
    return parseResponse(response);
  }
};

async function parseResponse(response) {
  if (response.status === 401) {
    api.clearToken();
    api.clearSession();
    showLogin();
    throw new Error('登录已过期，请重新登录');
  }
  const data = await response.json().catch(() => ({ message: '响应解析失败' }));
  if (!response.ok) {
    throw new Error(data.message || '请求失败');
  }
  return data;
}

function money(value) {
  return moneyFormatter.format(Number(value || 0));
}

function toast(message) {
  const target = document.querySelector('#toast');
  target.textContent = message;
  target.classList.add('show');
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => target.classList.remove('show'), 2400);
}

function showLogin() {
  document.querySelector('#loginView').style.display = 'flex';
  document.querySelector('#appShell').style.display = 'none';
}

function showApp() {
  document.querySelector('#loginView').style.display = 'none';
  document.querySelector('#appShell').style.display = 'grid';
  renderUserInfo();
  applyPermissionVisibility();
}

function renderUserInfo() {
  const s = state.session;
  if (!s) return;
  document.querySelector('#userDisplayName').textContent = s.displayName;
  document.querySelector('#userRoleLabel').textContent = s.roleLabel;
  document.querySelector('#userAvatar').textContent = s.displayName.charAt(0);
}

function hasPermission(perm) {
  if (!state.session) return false;
  if (state.session.role === 'admin') {
    if (perm === 'audit') return true;
    return state.session.permissions.includes(perm);
  }
  if (perm === 'audit') return state.session.permissions.includes('audit:view_own');
  return state.session.permissions.includes(perm);
}

function isAdmin() {
  return state.session?.role === 'admin';
}

function applyPermissionVisibility() {
  document.querySelectorAll('[data-perm]').forEach((el) => {
    const perm = el.dataset.perm;
    if (hasPermission(perm)) {
      el.style.display = '';
    } else {
      el.style.display = 'none';
    }
  });
  document.querySelectorAll('[data-perm-filter="admin"]').forEach((el) => {
    el.style.display = isAdmin() ? '' : 'none';
  });
  document.querySelector('#auditScopeHint').textContent = isAdmin()
    ? '（管理员视图：可查看所有操作记录）'
    : '（操作员视图：仅显示您自己的操作记录）';
}

async function loadData() {
  const tasks = [
    api.get('/api/summary'),
    api.get('/api/props'),
    api.get('/api/rentals')
  ];
  if (isAdmin()) {
    tasks.push(api.get('/api/auth/users'));
  }
  const [summary, props, rentals, users] = await Promise.all(tasks);
  state.summary = summary;
  state.props = props;
  state.rentals = rentals;
  if (users) state.users = users;
  renderAll();
}

function renderAll() {
  renderSummary();
  renderActiveRentals();
  renderStockAlerts();
  renderProps();
  renderRentalPicker();
  renderRentals();
  renderReturns();
  if (isAdmin()) {
    renderUsers();
  }
}

function renderSummary() {
  const cards = [
    ['道具种类', state.summary.propCount],
    ['可租库存', state.summary.availableUnits],
    ['租借中订单', state.summary.activeRentalCount],
    ['待收赔付', money(state.summary.compensationReceivable)]
  ];
  if (state.summary.scrappedCount) {
    cards.push(['已报废道具', state.summary.scrappedCount]);
  }
  document.querySelector('#summaryCards').innerHTML = cards
    .map(([label, value]) => `<article class="metric"><span>${label}</span><strong>${value}</strong></article>`)
    .join('');
}

function renderActiveRentals() {
  const active = state.rentals.filter((rental) => rental.status === 'rented');
  document.querySelector('#activeRentalRows').innerHTML = active.length
    ? active
        .map(
          (rental) => `
          <tr>
            <td>${rental.orderNo}</td>
            <td>${rental.crewName}</td>
            <td>${rental.sceneName}</td>
            <td>${money(rental.rentTotal)}</td>
            <td>${money(rental.depositTotal)}</td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="5" class="empty">暂无待归还订单</td></tr>';
}

function renderStockAlerts() {
  const alerts = state.props.filter((prop) =>
    prop.status !== 'scrapped' && prop.stockAvailable <= Math.max(1, Math.floor(prop.stockTotal * 0.25))
  );
  document.querySelector('#stockAlerts').innerHTML = alerts.length
    ? alerts
        .map(
          (prop) => `
          <article class="alert-item">
            <strong>${prop.name}</strong>
            <div class="meta">可租 ${prop.stockAvailable} / 总库存 ${prop.stockTotal}，编号 ${prop.code}</div>
          </article>`
        )
        .join('')
    : '<div class="empty">库存状态正常</div>';
}

function renderProps() {
  const canScrap = hasPermission('prop:scrap');
  document.querySelector('#propCards').innerHTML = state.props
    .map(
      (prop) => {
        const isScrapped = prop.status === 'scrapped';
        return `
      <article class="prop-card ${isScrapped ? 'scrapped' : ''}">
        <header>
          <div>
            <strong>${prop.name}</strong>
            <div class="meta">${prop.code} · ${prop.category}</div>
          </div>
          <span class="tag ${isScrapped ? 'danger' : (prop.stockAvailable === 0 ? 'danger' : '')}">
            ${isScrapped ? '已报废' : `可租 ${prop.stockAvailable}/${prop.stockTotal}`}
          </span>
        </header>
        <div class="line-list">
          <span>日租金 <span class="money">${money(prop.dailyRate)}</span>，押金 <span class="money">${money(prop.deposit)}</span></span>
          <span>替换价 ${money(prop.replacementValue)}</span>
          <span>${prop.conditionNote || '暂无成色备注'}</span>
          ${isScrapped ? `<span class="scrap-note">报废原因：${prop.scrapReason || '-'}（${new Date(prop.scrappedAt).toLocaleString('zh-CN')}）</span>` : ''}
        </div>
        ${!isScrapped && canScrap ? `
          <div class="prop-actions">
            <button class="danger-action" data-scrap-prop="${prop.id}">报废道具</button>
          </div>
        ` : ''}
      </article>`;
      }
    )
    .join('');

  document.querySelectorAll('[data-scrap-prop]').forEach((btn) => {
    btn.addEventListener('click', () => openScrapModal(btn.dataset.scrapProp));
  });
}

function renderRentalPicker() {
  const availableProps = state.props.filter((prop) => prop.status !== 'scrapped' && prop.stockAvailable > 0);
  document.querySelector('#rentalPropPicker').innerHTML = availableProps.length
    ? availableProps
        .map(
          (prop) => `
        <label class="picker-item">
          <span>
            <strong>${prop.name}</strong>
            <span class="meta">${prop.code} · ${money(prop.dailyRate)}/天 · 可租 ${prop.stockAvailable}</span>
          </span>
          <input type="number" min="0" max="${prop.stockAvailable}" value="0" data-prop-id="${prop.id}" />
        </label>`
        )
        .join('')
    : '<div class="empty">暂无可租道具</div>';
}

function renderRentals() {
  document.querySelector('#rentalCards').innerHTML = state.rentals.length
    ? state.rentals
        .map(
          (rental) => `
      <article class="rental-card">
        <header>
          <div>
            <strong>${rental.orderNo}</strong>
            <div class="meta">${rental.crewName} · ${rental.sceneName}</div>
          </div>
          <span class="tag ${rental.status === 'returned' ? '' : 'warn'}">${rental.status === 'returned' ? '已归还' : '租借中'}</span>
        </header>
        <div class="line-list">
          <span>${rental.startDate} 至 ${rental.endDate}</span>
          <span>${rental.items.map((item) => `${item.propName} x${item.quantity}`).join('，')}</span>
          <span>租金 <span class="money">${money(rental.rentTotal)}</span>，押金 <span class="money">${money(rental.depositTotal)}</span>，赔付 <span class="money">${money(rental.compensationTotal)}</span></span>
        </div>
      </article>`
        )
        .join('')
    : '<div class="empty">暂无租赁单</div>';
}

function renderReturns() {
  const active = state.rentals.filter((rental) => rental.status === 'rented');
  document.querySelector('#returnCards').innerHTML = active.length
    ? active
        .map(
          (rental) => `
      <form class="return-card" data-rental-id="${rental.id}">
        <header>
          <div>
            <strong>${rental.orderNo}</strong>
            <div class="meta">${rental.crewName} · 押金 ${money(rental.depositTotal)}</div>
          </div>
          <span class="tag warn">待验损</span>
        </header>
        ${rental.items
          .map(
            (item) => `
          <div class="return-item" data-item-id="${item.id}">
            <div>
              <strong>${item.propName} x${item.quantity}</strong>
              <div class="meta">单项押金 ${money(item.depositAmount)}</div>
            </div>
            <label>损耗程度
              <select name="damageLevel">
                ${Object.entries(damageLabels)
                  .map(([value, label]) => `<option value="${value}">${label}</option>`)
                  .join('')}
              </select>
            </label>
            <label>归还备注<input name="returnCondition" placeholder="划痕、缺件或已清点" /></label>
          </div>`
          )
          .join('')}
        <div class="actions">
          <label>已收赔付款<input name="paidTotal" type="number" min="0" value="0" /></label>
          <button type="submit" class="primary-action">确认归还</button>
        </div>
      </form>`
        )
        .join('')
    : '<div class="empty">当前没有待归还订单</div>';

  document.querySelectorAll('.return-card').forEach((form) => {
    form.addEventListener('submit', handleReturnSubmit);
  });
}

async function renderAuditTypesAndUsers() {
  try {
    const [typeData, _] = await Promise.all([
      fetch('/api/audit/types').then((r) => r.json()),
      Promise.resolve()
    ]);
    state.auditTypes = typeData.types || [];
    const typeSelect = document.querySelector('#auditFilterForm [name="type"]');
    typeSelect.innerHTML = '<option value="">全部类型</option>' +
      state.auditTypes.map((t) => `<option value="${t.value}">${t.label}</option>`).join('');

    if (isAdmin()) {
      const opSelect = document.querySelector('#auditFilterForm [name="operatorId"]');
      const opHtml = '<option value="">全部操作人</option>' +
        state.users.map((u) => `<option value="${u.id}">${u.displayName}（${u.username}）</option>`).join('');
      opSelect.innerHTML = opHtml;
    }
  } catch (err) {
    console.error('加载枚举失败:', err);
  }
}

async function loadAuditLogs() {
  const params = new URLSearchParams();
  if (state.filters.type) params.set('type', state.filters.type);
  if (state.filters.operatorId && isAdmin()) params.set('operatorId', state.filters.operatorId);
  if (state.filters.startTime) params.set('startTime', state.filters.startTime);
  if (state.filters.endTime) params.set('endTime', state.filters.endTime);
  const qs = params.toString();
  const result = await api.get(`/api/audit/logs${qs ? '?' + qs : ''}`);
  state.auditLogs = result.list || [];
  renderAuditLogs();
}

function formatDateTime(iso) {
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
  } catch {
    return iso;
  }
}

function renderAuditLogs() {
  const rows = document.querySelector('#auditLogRows');
  if (!state.auditLogs.length) {
    rows.innerHTML = '<tr><td colspan="4" class="empty">暂无日志记录</td></tr>';
    return;
  }
  rows.innerHTML = state.auditLogs.map((log) => {
    const color = logTypeColors[log.type] || '';
    return `<tr>
      <td class="time-col">${formatDateTime(log.createdAt)}</td>
      <td><span class="log-tag log-tag-${color}">${log.typeLabel || log.type}</span></td>
      <td>${escapeHtml(log.operatorName)}</td>
      <td class="summary-col"><div title="${escapeAttr(log.summary)}">${escapeHtml(log.summary)}</div></td>
    </tr>`;
  }).join('');
}

function renderUsers() {
  const rows = document.querySelector('#userRows');
  if (!rows) return;
  if (!state.users.length) {
    rows.innerHTML = '<tr><td colspan="5" class="empty">暂无用户</td></tr>';
    return;
  }
  rows.innerHTML = state.users.map((u) => {
    const isSelf = u.id === state.session.userId;
    return `<tr>
      <td>${escapeHtml(u.username)}</td>
      <td>${escapeHtml(u.displayName)}</td>
      <td><span class="tag ${u.role === 'admin' ? 'warn' : ''}">${u.role === 'admin' ? '管理员' : '操作员'}</span></td>
      <td>${formatDateTime(u.createdAt)}</td>
      <td>
        <select data-change-role="${u.id}" ${isSelf ? 'disabled title="不能修改自己的角色"' : ''}>
          <option value="operator" ${u.role === 'operator' ? 'selected' : ''}>操作员</option>
          <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>管理员</option>
        </select>
      </td>
    </tr>`;
  }).join('');
  rows.querySelectorAll('[data-change-role]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const uid = sel.dataset.changeRole;
      const newRole = sel.value;
      try {
        await api.patch(`/api/auth/users/${uid}/role`, { role: newRole });
        toast('角色已更新');
        await loadData();
      } catch (err) {
        toast(err.message);
        await loadData();
      }
    });
  });
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}
function escapeAttr(s) {
  return escapeHtml(s);
}

function bindNavigation() {
  document.querySelectorAll('.nav-item').forEach((button) => {
    button.addEventListener('click', () => {
      const view = button.dataset.view;
      document.querySelectorAll('.nav-item').forEach((item) => item.classList.remove('active'));
      document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
      button.classList.add('active');
      const target = document.querySelector(`#${view}`);
      if (target) target.classList.add('active');
      if (view === 'audit') {
        renderAuditTypesAndUsers().then(() => loadAuditLogs());
      }
    });
  });
}

function openScrapModal(propId) {
  const prop = state.props.find((p) => p.id === propId);
  if (!prop) return;
  state.currentScrapPropId = propId;
  document.querySelector('#scrapPropInfo').innerHTML = `
    <div class="scrap-info-row">
      <span>道具名称：</span><strong>${escapeHtml(prop.name)}</strong>
    </div>
    <div class="scrap-info-row">
      <span>编号：</span><span>${escapeHtml(prop.code)}</span>
    </div>
    <div class="scrap-info-row">
      <span>库存：</span><span>${prop.stockAvailable} / ${prop.stockTotal}</span>
    </div>
  `;
  document.querySelector('#scrapForm').reset();
  document.querySelector('#scrapModal').style.display = 'flex';
}

function closeScrapModal() {
  state.currentScrapPropId = null;
  document.querySelector('#scrapModal').style.display = 'none';
}

function bindModals() {
  document.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', closeScrapModal);
  });
  document.querySelector('#scrapModal').addEventListener('click', (e) => {
    if (e.target.id === 'scrapModal') closeScrapModal();
  });
}

function formDataToObject(form) {
  return Object.fromEntries(new FormData(form).entries());
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  const payload = formDataToObject(event.currentTarget);
  try {
    const session = await api.post('/api/auth/login', payload);
    api.setToken(session.token);
    api.setSession(session);
    toast(`欢迎回来，${session.displayName}`);
    showApp();
    await loadData();
  } catch (err) {
    toast(err.message);
  }
}

async function handleLogout() {
  try {
    await api.post('/api/auth/logout', {});
  } catch (_) {}
  api.clearToken();
  api.clearSession();
  showLogin();
  toast('已退出登录');
}

async function handlePropSubmit(event) {
  event.preventDefault();
  const payload = formDataToObject(event.currentTarget);
  await api.post('/api/props', payload);
  event.currentTarget.reset();
  toast('道具已入库');
  await loadData();
}

async function handleRentalSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = formDataToObject(form);
  payload.items = [...document.querySelectorAll('#rentalPropPicker input')]
    .map((input) => ({ propId: input.dataset.propId, quantity: Number(input.value) }))
    .filter((item) => item.quantity > 0);

  await api.post('/api/rentals', payload);
  form.reset();
  toast('租赁单已生成，库存已占用');
  await loadData();
}

async function handleReturnSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = {
    paidTotal: Number(new FormData(form).get('paidTotal') || 0),
    items: [...form.querySelectorAll('.return-item')].map((row) => ({
      itemId: row.dataset.itemId,
      damageLevel: row.querySelector('[name="damageLevel"]').value,
      returnCondition: row.querySelector('[name="returnCondition"]').value
    }))
  };

  await api.post(`/api/rentals/${form.dataset.rentalId}/return`, payload);
  toast('归还已确认，赔付金额已计算');
  await loadData();
}

async function handleScrapSubmit(event) {
  event.preventDefault();
  const payload = formDataToObject(event.currentTarget);
  if (!state.currentScrapPropId) return;
  await api.post(`/api/props/${state.currentScrapPropId}/scrap`, payload);
  closeScrapModal();
  toast('道具已报废');
  await loadData();
}

function handleAuditFilterSubmit(event) {
  event.preventDefault();
  const data = formDataToObject(event.currentTarget);
  state.filters = { ...state.filters, ...data };
  loadAuditLogs().catch((err) => toast(err.message));
}

function handleAuditReset() {
  state.filters = { type: '', operatorId: '', startTime: '', endTime: '' };
  document.querySelector('#auditFilterForm').reset();
  loadAuditLogs().catch((err) => toast(err.message));
}

function bindForms() {
  document.querySelector('#loginForm').addEventListener('submit', handleLoginSubmit);
  document.querySelector('#logoutBtn').addEventListener('click', handleLogout);
  document.querySelector('#refreshBtn').addEventListener('click', () => {
    loadData().catch((err) => toast(err.message));
    if (document.querySelector('#audit').classList.contains('active')) {
      loadAuditLogs().catch((err) => toast(err.message));
    }
  });
  document.querySelector('#propForm').addEventListener('submit', (event) => {
    handlePropSubmit(event).catch((error) => toast(error.message));
  });
  document.querySelector('#rentalForm').addEventListener('submit', (event) => {
    handleRentalSubmit(event).catch((error) => toast(error.message));
  });
  document.querySelector('#scrapForm').addEventListener('submit', (event) => {
    handleScrapSubmit(event).catch((error) => toast(error.message));
  });
  document.querySelector('#auditFilterForm').addEventListener('submit', handleAuditFilterSubmit);
  document.querySelector('#auditResetBtn').addEventListener('click', handleAuditReset);
}

async function initApp() {
  bindNavigation();
  bindForms();
  bindModals();
  const savedSession = api.getSession();
  const savedToken = api.getToken();
  if (savedSession && savedToken) {
    try {
      const me = await api.get('/api/auth/me');
      api.setSession(me);
      showApp();
      await loadData();
      return;
    } catch {
      api.clearToken();
      api.clearSession();
    }
  }
  showLogin();
}

initApp();
