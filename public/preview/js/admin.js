// Mockup of the admin report editor: everything typed on the left appears in the report on the right.
(function () {
  var PRESETS = {
    peptide: [['Identity', 'LC-MS', '', '', 'PASS'], ['Purity', 'RP-HPLC', '', '≥ 98.0 %', 'PASS'], ['Content', 'RP-HPLC', '', '', 'PASS']],
    metals: [['Arsenic (As)', 'ICP-MS', 'Not detected', '≤ 1.5 ppm', 'PASS'], ['Cadmium (Cd)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm', 'PASS'], ['Lead (Pb)', 'ICP-MS', 'Not detected', '≤ 1.0 ppm', 'PASS'], ['Mercury (Hg)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm', 'PASS']],
    endotoxin: [['Endotoxin', 'LAL', '', '< 5.0 EU/mg', 'PASS']],
    sterility: [['Sterility', 'Membrane filtration', 'No growth', 'No growth, 14 days', 'PASS']]
  };
  var START = [
    ['Identity', 'LC-MS', 'Retatrutide, 4731.4 Da', '4731.33 ± 1 Da', 'PASS'], ['Purity', 'RP-HPLC', '99.70 %', '≥ 98.0 %', 'PASS'], ['Content', 'RP-HPLC', '10.32 mg', '9.0 – 11.0 mg', 'PASS'],
    ['Arsenic (As)', 'ICP-MS', 'Not detected', '≤ 1.5 ppm', 'PASS'], ['Cadmium (Cd)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm', 'PASS'], ['Lead (Pb)', 'ICP-MS', 'Not detected', '≤ 1.0 ppm', 'PASS'],
    ['Mercury (Hg)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm', 'PASS'], ['Endotoxin', 'LAL', '< 0.05 EU/mg', '< 5.0 EU/mg', 'PASS']
  ];
  var rowsBox = document.getElementById('rows');
  var sheet = document.getElementById('sheet');
  if (!rowsBox || !sheet) return;

  function el(tag, props, kids) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) { if (k === 'text') n.textContent = props[k]; else n.setAttribute(k, props[k]); });
    (kids || []).forEach(function (c) { n.appendChild(c); });
    return n;
  }
  function setAll(key, value) {
    sheet.querySelectorAll('[data-b="' + key + '"]').forEach(function (n) { n.textContent = value; });
  }

  function addRow(v) {
    var sel = el('select', { 'aria-label': 'Outcome' }, [el('option', { text: 'PASS' }), el('option', { text: 'FAIL' }), el('option', { text: 'INFO' })]);
    sel.value = v[4] || 'PASS';
    var del = el('button', { type: 'button', class: 'del', 'aria-label': 'Remove row' });
    del.innerHTML = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
    var row = el('div', { class: 'rrow' }, [
      el('input', { value: v[0], placeholder: 'Test', 'aria-label': 'Test' }), el('input', { value: v[1], placeholder: 'Method', 'aria-label': 'Method' }),
      el('input', { value: v[2], placeholder: 'Result', class: 'r', 'aria-label': 'Result' }), el('input', { value: v[3], placeholder: 'Specification', 'aria-label': 'Specification' }), sel, del
    ]);
    del.addEventListener('click', function () { row.remove(); render(); });
    rowsBox.appendChild(row);
    return row;
  }

  function render() {
    var body = sheet.querySelector('[data-rows]'); body.textContent = '';
    var fails = 0, purity = '—', content = '—', methods = [];
    rowsBox.querySelectorAll('.rrow').forEach(function (row) {
      var f = row.querySelectorAll('input'), sel = row.querySelector('select'), o = sel.value;
      sel.className = o === 'PASS' ? 'pass' : o === 'FAIL' ? 'fail' : '';
      if (o === 'FAIL') fails++;
      if (/purity/i.test(f[0].value) && f[2].value) purity = f[2].value;
      if (/content|quantity|amount/i.test(f[0].value) && f[2].value) content = f[2].value;
      if (f[1].value && methods.indexOf(f[1].value) < 0) methods.push(f[1].value);
      var out = el('span', { class: 'out' + (o === 'FAIL' ? ' fail' : o === 'INFO' ? ' info' : ''), text: o });
      body.appendChild(el('tr', {}, [el('td', { text: f[0].value }), el('td', { class: 'm', text: f[1].value }), el('td', { class: 'r', text: f[2].value }), el('td', { class: 's', text: f[3].value }), el('td', {}, [out])]));
    });
    var ok = fails === 0;
    setAll('t_overall', ok ? 'PASS' : 'FAIL'); setAll('t_purity', purity); setAll('t_content', content); setAll('t_methods', methods.join(', ') || '—');
    sheet.querySelectorAll('[data-b="t_overall"]').forEach(function (n) { n.className = ok ? 'pass' : 'fail'; });
    setAll('verdict_title', ok ? 'PASS' : 'FAIL');
    setAll('verdict_text', ok ? '· All results within specification.' : '· ' + fails + ' result' + (fails > 1 ? 's' : '') + ' outside specification.');
    var v = sheet.querySelector('[data-verdict]'); if (v) v.classList.toggle('fail', !ok);
    var total = rowsBox.querySelectorAll('.rrow').length, c = document.getElementById('count');
    if (c) c.textContent = total + ' result' + (total === 1 ? '' : 's') + ', ' + fails + ' fail' + (fails === 1 ? '' : 's');
  }

  START.forEach(addRow);
  rowsBox.addEventListener('input', render); rowsBox.addEventListener('change', render);
  document.getElementById('addrow').addEventListener('click', function () { addRow(['', '', '', '', 'PASS']).querySelector('input').focus(); render(); });
  document.querySelectorAll('[data-preset]').forEach(function (b) {
    b.addEventListener('click', function () { PRESETS[b.getAttribute('data-preset')].forEach(addRow); render(); });
  });
  document.querySelectorAll('[data-f]').forEach(function (inp) {
    inp.addEventListener('input', function () { setAll(inp.getAttribute('data-f'), inp.value); });
  });
  var trace = document.getElementById('showtrace');
  if (trace) trace.addEventListener('change', function () { var t = sheet.querySelector('[data-trace]'); if (t) t.style.display = trace.checked ? '' : 'none'; });

  function publish() {
    var toast = document.getElementById('toast'), state = document.getElementById('state');
    var no = (document.querySelector('[data-f="report_no"]') || {}).value || 'The report';
    document.getElementById('toastmsg').textContent = no + ' is live. The customer has been emailed.';
    state.textContent = 'Published'; state.classList.add('live');
    toast.classList.add('show'); setTimeout(function () { toast.classList.remove('show'); }, 4200);
  }
  document.getElementById('publish').addEventListener('click', publish);
  document.querySelectorAll('[data-publish]').forEach(function (b) { b.addEventListener('click', publish); });
  render();
})();
