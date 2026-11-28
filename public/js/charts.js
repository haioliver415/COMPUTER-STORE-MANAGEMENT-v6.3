// Offline high-DPI Canvas chart renderer for CSMS V6.3 (Line & Doughnut charts with hover tooltips & empty states)
(function () {
  function setupCanvas(canvas, heightPx) {
    var dpr = window.devicePixelRatio || 1;
    var parent = canvas.parentElement;
    var width = Math.max(240, (parent ? parent.clientWidth - 16 : 360));
    var height = heightPx || 240;
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, width: width, height: height };
  }

  function drawEmpty(ctx, w, h, text) {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 13px Inter, Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text || 'No data for this period', w / 2, h / 2);
  }

  function renderLineChart(canvas, labels, values, options) {
    if (!canvas) return;
    var opts = options || {};
    var fmt = opts.formatValue || function (v) { return (window.moneyFmt ? window.moneyFmt(v, 0) : '$' + Number(v || 0).toFixed(0)); };

    function draw(hoverIdx) {
      var s = setupCanvas(canvas, opts.height || 240);
      var ctx = s.ctx, w = s.width, h = s.height;
      ctx.clearRect(0, 0, w, h);

      var nums = (values || []).map(function (v) { return Math.max(0, Number(v) || 0); });
      if (!nums.length) return drawEmpty(ctx, w, h, opts.emptyText);
      var maxVal = Math.max.apply(null, nums);
      var niceMax = maxVal <= 0 ? 100 : Math.ceil(maxVal * 1.15 / 10) * 10;

      var padL = 56, padR = 18, padT = 18, padB = 32;
      var plotW = Math.max(60, w - padL - padR);
      var plotH = Math.max(60, h - padT - padB);

      // Horizontal grid lines & Y labels
      var steps = 4;
      ctx.font = '11px Inter, Segoe UI, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (var i = 0; i <= steps; i++) {
        var y = padT + plotH - (plotH * i / steps);
        var yVal = (niceMax * i / steps);
        ctx.strokeStyle = 'rgba(15,23,42,0.06)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.fillStyle = '#64748b';
        ctx.fillText(fmt(yVal), padL - 8, y);
      }

      var pts = nums.map(function (v, idx) {
        var x = padL + (nums.length === 1 ? plotW / 2 : (plotW * idx / (nums.length - 1)));
        var y = padT + plotH - (v / niceMax) * plotH;
        return { x: x, y: y, v: v, label: labels[idx] || '' };
      });

      // Area gradient
      var grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
      grad.addColorStop(0, 'rgba(99,102,241,0.22)');
      grad.addColorStop(1, 'rgba(99,102,241,0.01)');
      ctx.beginPath();
      ctx.moveTo(pts[0].x, padT + plotH);
      pts.forEach(function (p) { ctx.lineTo(p.x, p.y); });
      ctx.lineTo(pts[pts.length - 1].x, padT + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Line stroke
      ctx.beginPath();
      pts.forEach(function (p, idx) {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.strokeStyle = opts.color || '#6366f1';
      ctx.lineWidth = 2.5;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // X labels & points
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      pts.forEach(function (p, idx) {
        ctx.fillStyle = '#64748b';
        ctx.font = '11px Inter, Segoe UI, sans-serif';
        ctx.fillText(p.label, p.x, padT + plotH + 8);

        ctx.beginPath();
        ctx.arc(p.x, p.y, hoverIdx === idx ? 5.5 : 3.8, 0, Math.PI * 2);
        ctx.fillStyle = hoverIdx === idx ? '#4f46e5' : '#ffffff';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#6366f1';
        ctx.stroke();
      });

      // Tooltip
      if (hoverIdx != null && pts[hoverIdx]) {
        var hp = pts[hoverIdx];
        var tip = hp.label + ': ' + fmt(hp.v);
        ctx.font = '600 12px Inter, Segoe UI, sans-serif';
        var tw = ctx.measureText(tip).width + 16;
        var tx = Math.min(w - tw - 4, Math.max(4, hp.x - tw / 2));
        var ty = Math.max(4, hp.y - 32);
        ctx.fillStyle = '#1e293b';
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(tx, ty, tw, 24, 6) : ctx.rect(tx, ty, tw, 24);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tip, tx + tw / 2, ty + 12);
      }

      canvas._chartPoints = pts;
    }

    draw(null);
    canvas.onmousemove = function (e) {
      var pts = canvas._chartPoints || [];
      if (!pts.length) return;
      var rect = canvas.getBoundingClientRect();
      var mx = e.clientX - rect.left;
      var best = null, bestDist = 9999;
      pts.forEach(function (p, i) {
        var d = Math.abs(p.x - mx);
        if (d < bestDist && d < 36) { bestDist = d; best = i; }
      });
      draw(best);
    };
    canvas.onmouseleave = function () { draw(null); };
    window.addEventListener('resize', function () { draw(null); });
  }

  function renderDoughnutChart(canvas, labels, values, colors, options) {
    if (!canvas) return;
    var opts = options || {};
    var palette = colors || ['#6366f1', '#10b981', '#f59e0b', '#ef4444', '#06b6d4'];
    var fmt = opts.formatValue || function (v) { return (window.moneyFmt ? window.moneyFmt(v) : '$' + Number(v || 0).toFixed(2)); };

    function draw() {
      var s = setupCanvas(canvas, opts.height || 240);
      var ctx = s.ctx, w = s.width, h = s.height;
      ctx.clearRect(0, 0, w, h);

      var nums = (values || []).map(function (v) { return Math.max(0, Number(v) || 0); });
      var total = nums.reduce(function (a, b) { return a + b; }, 0);
      if (total <= 0) return drawEmpty(ctx, w, h, opts.emptyText || 'No completed sales yet');

      var legendH = 44;
      var cx = w / 2;
      var cy = (h - legendH) / 2 + 4;
      var radius = Math.max(40, Math.min(cx - 24, cy - 16));
      var inner = radius * 0.64;

      var start = -Math.PI / 2;
      nums.forEach(function (v, idx) {
        if (v <= 0) return;
        var slice = (v / total) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, start, start + slice);
        ctx.arc(cx, cy, inner, start + slice, start, true);
        ctx.closePath();
        ctx.fillStyle = palette[idx % palette.length];
        ctx.fill();
        start += slice;
      });

      // Center total label
      ctx.fillStyle = '#64748b';
      ctx.font = '500 11px Inter, Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Total', cx, cy - 9);
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 14px Inter, Segoe UI, sans-serif';
      ctx.fillText(fmt(total), cx, cy + 10);

      // Bottom legend
      ctx.font = '11.5px Inter, Segoe UI, sans-serif';
      var items = labels.map(function (l, i) {
        var pct = total > 0 ? Math.round((nums[i] || 0) * 100 / total) : 0;
        return { label: l + ' (' + pct + '%)', color: palette[i % palette.length] };
      });
      var totalLegendW = items.reduce(function (acc, it) { return acc + ctx.measureText(it.label).width + 26; }, 0);
      var lx = Math.max(10, (w - totalLegendW) / 2);
      var ly = h - 20;
      items.forEach(function (it) {
        ctx.fillStyle = it.color;
        ctx.beginPath();
        ctx.arc(lx + 5, ly, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#334155';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(it.label, lx + 14, ly);
        lx += ctx.measureText(it.label).width + 26;
      });
    }

    draw();
    window.addEventListener('resize', draw);
  }

  window.CSMSCharts = {
    renderLineChart: renderLineChart,
    renderDoughnutChart: renderDoughnutChart
  };
})();
