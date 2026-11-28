(function () {
  function escapeHtml(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function getStoreConfig() {
    return window.STORE_CONFIG || {
      currencySymbol: '$',
      currencyCode: 'USD',
      secondSymbol: '៛',
      secondCode: 'KHR',
      exchangeRate: 4100,
      taxRate: 0
    };
  }

  function moneyFmt(n, decimals) {
    var cfg = getStoreConfig();
    var sym = cfg.currencySymbol || '$';
    var d = decimals === undefined ? 2 : decimals;
    var val = Number(n) || 0;
    return sym + val.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function rielFmt(n) {
    var cfg = getStoreConfig();
    var sym = cfg.secondSymbol || '៛';
    var rate = Number(cfg.exchangeRate) || 4100;
    return sym + Math.round((Number(n) || 0) * rate).toLocaleString('en-US');
  }

  function showToast(msg, type) {
    var kind = type || 'primary';
    var el = document.createElement('div');
    el.className = 'toast show toast-' + kind;
    var span = document.createElement('span');
    span.className = 'toast-message';
    span.textContent = msg;
    el.appendChild(span);
    var host = document.getElementById('toastContainer') || document.body;
    host.appendChild(el);
    setTimeout(function () { el.remove(); }, 3500);
  }

  function getCsrfToken() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute('content') || '' : '';
  }

  // Automatic CSRF header injection for same-origin fetch calls
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  if (nativeFetch) {
    window.fetch = function (input, init) {
      init = init ? Object.assign({}, init) : {};
      var method = String(init.method || (input && input.method) || 'GET').toUpperCase();
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var sameOrigin = !url || url.startsWith('/') || url.startsWith(window.location.origin);
      if (sameOrigin && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        var token = getCsrfToken();
        if (token) {
          var headers = new Headers(init.headers || {});
          if (!headers.has('X-CSRF-Token')) headers.set('X-CSRF-Token', token);
          init.headers = headers;
        }
      }
      return nativeFetch(input, init);
    };
  }

  // Confirm modal helper supporting context-appropriate title, button text & button style
  var confirmCallback = null;
  function confirmActionModal(msg, cb, options) {
    var opts = options || {};
    var modalEl = document.getElementById('confirmModal');
    var msgEl = document.getElementById('confirmMsg');
    var titleEl = document.getElementById('confirmTitleText');
    var btnEl = document.getElementById('confirmAction');
    if (!modalEl || !msgEl || !btnEl || typeof bootstrap === 'undefined') {
      if (window.confirm(msg) && typeof cb === 'function') cb();
      return;
    }
    msgEl.textContent = msg;
    if (titleEl) titleEl.textContent = opts.title || 'Confirm';
    btnEl.textContent = opts.confirmText || (opts.btnClass ? 'Confirm' : (btnEl.dataset.defaultLabel || 'Delete'));
    btnEl.className = 'btn ' + (opts.btnClass || 'btn-danger');
    confirmCallback = cb;
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }

  function toggleMobileSidebar(forceOpen) {
    var sidebar = document.querySelector('.sidebar');
    var backdrop = document.getElementById('sidebarBackdrop');
    if (!sidebar) return;
    var open = typeof forceOpen === 'boolean' ? forceOpen : !sidebar.classList.contains('mobile-open');
    sidebar.classList.toggle('mobile-open', open);
    if (backdrop) backdrop.classList.toggle('show', open);
  }

  function initFileCompactInputs(scope) {
    (scope || document).querySelectorAll('.file-compact input[type="file"]').forEach(function (inp) {
      if (inp.dataset.fileBound === '1') return;
      inp.dataset.fileBound = '1';
      var labelWrap = inp.closest('.file-compact');
      var span = labelWrap ? labelWrap.querySelector('span') : null;
      var defaultText = span ? span.textContent : 'Choose';
      inp.addEventListener('change', function () {
        if (!span || !labelWrap) return;
        if (inp.files && inp.files[0]) {
          span.textContent = inp.files[0].name;
          labelWrap.title = inp.files[0].name;
          labelWrap.classList.add('has-file');
        } else {
          span.textContent = defaultText;
          labelWrap.title = '';
          labelWrap.classList.remove('has-file');
        }
      });
    });
  }

  window.escapeHtml = escapeHtml;
  window.moneyFmt = moneyFmt;
  window.rielFmt = rielFmt;
  window.showToast = showToast;
  window.getCsrfToken = getCsrfToken;
  window.confirmActionModal = confirmActionModal;
  window.confirmDelete = confirmActionModal;
  window.toggleMobileSidebar = toggleMobileSidebar;

  // V6.3 centered searchable selector used by Product, Customer and Supplier fields.
  var state = { select: null, type: 'product', items: [], activeIndex: -1, controller: null, timer: null };

  function ensureOverlay() {
    if (document.getElementById('smartPickerOverlay')) return;
    var overlay = document.createElement('div');
    overlay.id = 'smartPickerOverlay';
    overlay.className = 'smart-picker-overlay d-none';
    overlay.innerHTML =
      '<div class="smart-picker-panel" role="dialog" aria-modal="true">' +
        '<div class="smart-picker-header">' +
          '<div><h5 class="mb-0" id="smartPickerTitle">Select</h5><div class="small text-muted" id="smartPickerHint">Search or show all</div></div>' +
          '<button type="button" class="btn-close" id="smartPickerClose" aria-label="Close"></button>' +
        '</div>' +
        '<div class="smart-picker-search-row">' +
          '<div class="input-group"><span class="input-group-text"><i class="bi bi-search"></i></span><input id="smartPickerSearch" class="form-control" autocomplete="off" placeholder="Search..."><button class="btn btn-outline-secondary" type="button" id="smartPickerShowAll">Show all</button></div>' +
        '</div>' +
        '<div id="smartPickerResults" class="smart-picker-results"></div>' +
        '<div class="smart-picker-footer"><span id="smartPickerCount" class="small text-muted"></span><span class="small text-muted">↑ ↓ Enter to choose · Esc to close</span></div>' +
      '</div>';
    document.body.appendChild(overlay);
    document.getElementById('smartPickerClose').addEventListener('click', closePicker);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) closePicker(); });
    document.getElementById('smartPickerShowAll').addEventListener('click', function () {
      document.getElementById('smartPickerSearch').value = '';
      runSearch(true);
    });
    document.getElementById('smartPickerSearch').addEventListener('input', function () {
      clearTimeout(state.timer);
      state.timer = setTimeout(function () { runSearch(false); }, 130);
    });
    document.getElementById('smartPickerSearch').addEventListener('keydown', function (e) {
      var buttons = document.querySelectorAll('#smartPickerResults .smart-picker-result[data-index]');
      if (e.key === 'Escape') { e.preventDefault(); closePicker(); return; }
      if (e.key === 'ArrowDown' && buttons.length) {
        e.preventDefault();
        state.activeIndex = Math.min(buttons.length - 1, state.activeIndex + 1);
      } else if (e.key === 'ArrowUp' && buttons.length) {
        e.preventDefault();
        state.activeIndex = Math.max(0, state.activeIndex - 1);
      } else if (e.key === 'Enter' && buttons.length) {
        e.preventDefault();
        chooseItem(state.items[Math.max(0, state.activeIndex)]);
        return;
      }
      buttons.forEach(function (b, i) { b.classList.toggle('active', i === state.activeIndex); });
      if (state.activeIndex >= 0 && buttons[state.activeIndex]) {
        buttons[state.activeIndex].scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function typeConfig(type) {
    if (type === 'customer') return { title: 'Select Customer', hint: 'Search customer name or phone number', endpoint: '/pos/customers/search', key: 'customers' };
    if (type === 'supplier') return { title: 'Select Dealer / Supplier', hint: 'Search supplier name, phone or email', endpoint: '/api/supplier-search', key: 'suppliers' };
    return { title: 'Select Product', hint: 'Search name, Product Code, Barcode, Unit Code or Serial Number', endpoint: '/api/product-search', key: 'products' };
  }

  function itemFromOption(o, type) {
    var text = String(o.textContent || '').trim();
    return {
      id: o.value,
      name: o.dataset.name || text.split(' · ')[0].replace(/\s*\([^)]*\)$/, '').trim(),
      product_code: o.dataset.code || '',
      barcode: o.dataset.barcode || '',
      stock_qty: o.dataset.stock || '',
      tracking_mode: o.dataset.tracking || '',
      buy_price: o.dataset.price || '',
      phone: o.dataset.phone || '',
      email: o.dataset.email || '',
      _optionText: text,
      _local: true,
      _type: type
    };
  }

  function localResults(select, q, type) {
    q = String(q || '').trim().toLowerCase();
    return Array.from(select.options).filter(function (o) {
      if (!o.value) return false;
      var hay = [o.textContent, o.dataset.name, o.dataset.code, o.dataset.barcode, o.dataset.phone, o.dataset.email, o.dataset.unit, o.dataset.serial].join(' ').toLowerCase();
      return !q || hay.includes(q);
    }).map(function (o) { return itemFromOption(o, type); });
  }

  function displayText(item, type) {
    if (!item) return '';
    if (type === 'customer' || type === 'supplier') return item.name + (item.phone ? ' · ' + item.phone : '');
    return item.name + ' · ' + (item.product_code || '-');
  }

  function resultHtml(item, type, index) {
    var main = '<strong>' + escapeHtml(item.name || '-') + '</strong>';
    var code = '', meta = [];
    if (type === 'product') {
      code = '<code>' + escapeHtml(item.product_code || '-') + '</code>';
      if (item.barcode) meta.push('Barcode ' + item.barcode);
      if (item.matched_unit_code) meta.push('Unit ' + item.matched_unit_code);
      if (item.matched_serial) meta.push('Serial ' + item.matched_serial);
      if (!meta.length) meta.push([item.brand, item.model].filter(Boolean).join(' · '));
      return '<button type="button" class="smart-picker-result" data-index="' + index + '"><span class="smart-picker-main">' + main + code + '</span><span class="smart-picker-sub">' + escapeHtml(meta.filter(Boolean).join(' · ')) + '</span><span class="smart-picker-badge">Stock ' + escapeHtml(item.stock_qty == null ? '-' : item.stock_qty) + '</span></button>';
    }
    if (item.phone) meta.push(item.phone);
    if (item.email) meta.push(item.email);
    return '<button type="button" class="smart-picker-result" data-index="' + index + '"><span class="smart-picker-main">' + main + '</span><span class="smart-picker-sub">' + escapeHtml(meta.join(' · ') || 'No contact details') + '</span></button>';
  }

  function render(items) {
    state.items = items || [];
    state.activeIndex = -1;
    var box = document.getElementById('smartPickerResults');
    var count = document.getElementById('smartPickerCount');
    var emptyLabel = state.select && state.select.dataset.emptyLabel;
    var emptyButton = emptyLabel
      ? '<button type="button" class="smart-picker-result smart-picker-empty-choice" data-empty="1"><span class="smart-picker-main"><strong>' + escapeHtml(emptyLabel) + '</strong></span><span class="smart-picker-sub">Clear selection</span></button>'
      : '';
    if (!state.items.length) {
      box.innerHTML = emptyButton + '<div class="smart-picker-no-results">No matching result.</div>';
      count.textContent = '0 result';
    } else {
      box.innerHTML = emptyButton + state.items.map(function (item, i) { return resultHtml(item, state.type, i); }).join('');
      count.textContent = state.items.length + (state.items.length === 1 ? ' result' : ' results');
    }
    var empty = box.querySelector('[data-empty="1"]');
    if (empty) empty.addEventListener('click', function () { chooseEmpty(); });
    box.querySelectorAll('.smart-picker-result[data-index]').forEach(function (btn) {
      btn.addEventListener('click', function () { chooseItem(state.items[Number(btn.dataset.index)]); });
    });
  }

  function runSearch(showAll) {
    if (!state.select) return;
    var q = showAll ? '' : document.getElementById('smartPickerSearch').value.trim();
    var cfg = typeConfig(state.type);
    if (state.select.dataset.restrictOptions === '1') return render(localResults(state.select, q, state.type));
    if (state.controller) state.controller.abort();
    state.controller = new AbortController();
    document.getElementById('smartPickerResults').innerHTML = '<div class="smart-picker-loading"><span class="spinner-border spinner-border-sm"></span> Loading...</div>';
    fetch(cfg.endpoint + '?q=' + encodeURIComponent(q) + (showAll ? '&show_all=1' : ''), {
      signal: state.controller.signal,
      headers: { 'Accept': 'application/json' }
    })
      .then(function (r) {
        if (r.status === 401) {
          showToast('Session expired. Please sign in again.', 'warning');
          throw new Error('Unauthorized');
        }
        return r.json().then(function (d) { return { ok: r.ok, d: d }; });
      })
      .then(function (res) {
        if (!res.ok || (res.d && res.d.success === false)) {
          var msg = (res.d && (res.d.message || res.d.error)) || 'Search failed.';
          showToast(msg, 'warning');
          render(localResults(state.select, q, state.type));
          return;
        }
        var d = res.d;
        var items = d ? (d[cfg.key] || (Array.isArray(d) ? d : [])) : [];
        render(items.length || q ? items : localResults(state.select, q, state.type));
      })
      .catch(function (e) {
        if (e && e.name !== 'AbortError') render(localResults(state.select, q, state.type));
      });
  }

  function setOptionData(o, item, type) {
    o.dataset.name = item.name || '';
    if (type === 'product') {
      o.dataset.code = item.product_code || '';
      o.dataset.barcode = item.barcode || '';
      o.dataset.stock = item.stock_qty == null ? '' : item.stock_qty;
      o.dataset.tracking = item.tracking_mode || '';
      if (item.buy_price != null && item.buy_price !== '') o.dataset.price = item.buy_price;
      o.dataset.unit = item.matched_unit_code || '';
      o.dataset.serial = item.matched_serial || '';
    } else {
      o.dataset.phone = item.phone || '';
      o.dataset.email = item.email || '';
    }
  }

  function chooseItem(item) {
    if (!state.select || !item) return;
    var select = state.select, type = state.type;
    var o = Array.from(select.options).find(function (x) { return String(x.value) === String(item.id); });
    if (!o && select.dataset.restrictOptions === '1') return;
    if (!o) {
      o = document.createElement('option');
      o.value = item.id;
      select.appendChild(o);
    }
    o.textContent = item._optionText || displayText(item, type) + (type === 'product' ? ' (Stock ' + (item.stock_qty || 0) + ')' : '');
    setOptionData(o, item, type);
    select.value = String(item.id);
    select.dataset.matchedUnitCode = item.matched_unit_code || '';
    select.dataset.matchedSerial = item.matched_serial || '';
    if (select._smartDisplay) {
      select._smartDisplay.value = displayText(item, type);
      select._smartDisplay.classList.remove('is-invalid');
    }
    closePicker();
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function chooseEmpty() {
    if (!state.select) return;
    var s = state.select;
    s.value = '';
    s.dataset.matchedUnitCode = '';
    s.dataset.matchedSerial = '';
    if (s._smartDisplay) s._smartDisplay.value = s.dataset.emptyLabel || '';
    closePicker();
    s.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function openPicker(select, type) {
    if (!select || select.disabled) return;
    ensureOverlay();
    state.select = select;
    state.type = type;
    state.items = [];
    state.activeIndex = -1;
    var cfg = typeConfig(type);
    document.getElementById('smartPickerTitle').textContent = cfg.title;
    document.getElementById('smartPickerHint').textContent = cfg.hint;
    var search = document.getElementById('smartPickerSearch');
    search.value = '';
    search.placeholder = cfg.hint;
    document.getElementById('smartPickerOverlay').classList.remove('d-none');
    document.body.classList.add('smart-picker-open');
    runSearch(true);
    setTimeout(function () { search.focus(); }, 30);
  }

  function closePicker() {
    var overlay = document.getElementById('smartPickerOverlay');
    if (overlay) overlay.classList.add('d-none');
    document.body.classList.remove('smart-picker-open');
    if (state.controller) state.controller.abort();
    state.controller = null;
    state.select = null;
    state.items = [];
    state.activeIndex = -1;
  }

  function initSelect(select, type) {
    if (!select || select.dataset.smartPickerReady === '1') return;
    select.dataset.smartPickerReady = '1';
    var required = select.required;
    select.required = false;
    select.classList.add('smart-picker-source');
    select.style.display = 'none';
    var wrap = document.createElement('div');
    wrap.className = 'smart-picker-field input-group';
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(select);
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-control smart-picker-display';
    input.readOnly = true;
    input.placeholder = select.dataset.placeholder || typeConfig(type).hint;
    wrap.insertBefore(input, select);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-outline-secondary smart-picker-open-btn';
    btn.innerHTML = '<i class="bi bi-search"></i>';
    wrap.appendChild(btn);
    select._smartDisplay = input;
    select.dataset.wasRequired = required ? '1' : '0';

    function currentLabel() {
      var o = select.selectedOptions && select.selectedOptions[0];
      if (o && o.value) return String(o.textContent || '').replace(/\s*\(Stock.*\)$/, '').trim();
      return select.dataset.emptyLabel || '';
    }
    input.value = currentLabel();

    // Open only on click or intentional keyboard trigger (prevents double-open & focus loops)
    input.addEventListener('click', function () { openPicker(select, type); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        openPicker(select, type);
      }
    });
    btn.addEventListener('click', function () { openPicker(select, type); });
    select.addEventListener('change', function () {
      if (!select.value) {
        input.value = select.dataset.emptyLabel || '';
        return;
      }
      var o = select.selectedOptions[0];
      if (o) input.value = String(o.textContent || '').replace(/\s*\(Stock.*\)$/, '').trim();
    });
  }

  window.initProductSearchSelect = function (select) { initSelect(select, 'product'); };
  window.initCustomerSearchSelect = function (select) { initSelect(select, 'customer'); };
  window.initSupplierSearchSelect = function (select) { initSelect(select, 'supplier'); };
  window.initAllSmartSearchSelects = function (scope) {
    scope = scope || document;
    scope.querySelectorAll('select.product-search-select').forEach(window.initProductSearchSelect);
    scope.querySelectorAll('select.customer-search-select').forEach(window.initCustomerSearchSelect);
    scope.querySelectorAll('select.supplier-search-select').forEach(window.initSupplierSearchSelect);
    initFileCompactInputs(scope);
  };
  window.initAllProductSearchSelects = window.initAllSmartSearchSelects;

  document.addEventListener('DOMContentLoaded', function () {
    ensureOverlay();
    window.initAllSmartSearchSelects(document);
    var confirmBtn = document.getElementById('confirmAction');
    if (confirmBtn) {
      confirmBtn.addEventListener('click', function () {
        var modalEl = document.getElementById('confirmModal');
        var m = modalEl && typeof bootstrap !== 'undefined' ? bootstrap.Modal.getInstance(modalEl) : null;
        if (m) m.hide();
        if (confirmCallback) {
          var cb = confirmCallback;
          confirmCallback = null;
          cb();
        }
      });
    }
  });

  document.addEventListener('keydown', function (e) {
    var overlay = document.getElementById('smartPickerOverlay');
    if (e.key === 'Escape' && overlay && !overlay.classList.contains('d-none')) closePicker();
  });

  function injectFormCsrf(form) {
    if (!form || form.tagName !== 'FORM') return;
    var method = String(form.getAttribute('method') || 'GET').toUpperCase();
    if (method === 'GET') return;
    var token = getCsrfToken();
    if (!token) return;
    var existing = form.querySelector('input[name="_csrf"]');
    if (!existing) {
      existing = document.createElement('input');
      existing.type = 'hidden';
      existing.name = '_csrf';
      form.appendChild(existing);
    }
    existing.value = token;
    var enctype = String(form.getAttribute('enctype') || '').toLowerCase();
    if (enctype === 'multipart/form-data') {
      var rawAction = form.getAttribute('action') || window.location.pathname;
      if (rawAction && rawAction.indexOf('_csrf=') === -1) {
        form.setAttribute('action', rawAction + (rawAction.indexOf('?') >= 0 ? '&' : '?') + '_csrf=' + encodeURIComponent(token));
      }
    }
  }

  // Ensure programmatic form.submit() also carries CSRF token
  if (typeof HTMLFormElement !== 'undefined' && HTMLFormElement.prototype && HTMLFormElement.prototype.submit) {
    var nativeFormSubmit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function () {
      injectFormCsrf(this);
      return nativeFormSubmit.call(this);
    };
  }

  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || form.tagName !== 'FORM') return;
    injectFormCsrf(form);

    // Validate visible required smart-picker selects
    var bad = Array.from(form.querySelectorAll('select.smart-picker-source[data-was-required="1"]')).find(function (s) {
      if (s.disabled) return false;
      var hiddenAncestor = s.closest('.d-none');
      if (hiddenAncestor && form.contains(hiddenAncestor)) return false;
      return !s.value;
    });
    if (bad) {
      e.preventDefault();
      if (bad._smartDisplay) {
        bad._smartDisplay.classList.add('is-invalid');
        openPicker(bad, bad.classList.contains('supplier-search-select') ? 'supplier' : bad.classList.contains('customer-search-select') ? 'customer' : 'product');
      }
      showToast('Please search and select a valid item.', 'warning');
    }
  }, true);
})();
