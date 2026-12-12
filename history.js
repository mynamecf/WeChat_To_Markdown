/**
 * history.js —— 导出记录页
 *
 * 只做三件事：读 storage 里的记录、按关键词筛、把结果渲染成表。
 * 检索与高亮的实现全在 lib/history.js（预建索引 / 多词 AND / 字段权重），
 * 这里只负责 DOM 与输入事件的粘合 —— 页面逻辑薄一点，测试才好钉住规则层。
 */
(function () {
  'use strict';

  var MAX_RENDER = 400;              // 单屏最多渲染多少行，超出用一行提示代替
  var KEY = WXMD_HISTORY.STORAGE_KEY;

  var $ = function (id) { return document.getElementById(id); };

  var all = [];                      // 全部记录（新的在前）
  var engine = WXMD_HISTORY.createSearch([]);
  var shown = [];                    // 本次渲染出来的记录，供点击时反查
  var terms = [];

  /** 记录里的字段都可能来自外部，落进 HTML 前一律转义（属性里也一样） */
  var esc = WXMD_HISTORY.escapeHtml;

  function modeLabel(mode) {
    return mode === 'online' ? '保留在线链接' : '下载到本地';
  }

  function applyList(raw) {
    var list = Array.isArray(raw) ? raw : [];
    all = list.map(function (e) { return WXMD_HISTORY.normalize(e); }).filter(Boolean);
    engine = WXMD_HISTORY.createSearch(all);
    $('btnClear').disabled = all.length === 0;
  }

  function render(query) {
    var t0 = performance.now();
    var rows = engine.search(query);
    var cost = performance.now() - t0;

    terms = WXMD_HISTORY.splitTerms(query);

    var take = rows.slice(0, MAX_RENDER);
    shown = new Array(take.length);

    var html = new Array(take.length);
    for (var i = 0; i < take.length; i++) {
      var rec = take[i].item;
      shown[i] = rec;

      var titleHtml;
      if (rec.url) {
        titleHtml = '<a href="' + esc(rec.url) + '" target="_blank" rel="noopener noreferrer"'
          + ' title="打开原文：' + esc(rec.url) + '">'
          + WXMD_HISTORY.highlight(rec.title || '（无标题）', terms) + '</a>';
      } else {
        titleHtml = '<span class="t">' + WXMD_HISTORY.highlight(rec.title || '（无标题）', terms) + '</span>';
      }

      var authorHtml = rec.author
        ? '<button type="button" class="author-btn" data-author="' + esc(rec.author)
          + '" title="按作者筛选：' + esc(rec.author) + '">'
          + WXMD_HISTORY.highlight(rec.author, terms) + '</button>'
        : '<span class="muted">—</span>';

      var when = WXMD_HISTORY.formatTime(rec.exportedAt);
      // 悬停显示落盘路径与导出模式：表格只有四列，这些是「需要时才查」的信息
      var rowTitle = modeLabel(rec.mode) + (rec.file ? '\n文件：' + rec.file : '');

      html[i] = '<tr title="' + esc(rowTitle) + '">'
        + '<td class="idx">' + (i + 1) + '</td>'
        + '<td class="title-cell">' + titleHtml + '</td>'
        + '<td>' + authorHtml + '</td>'
        + '<td class="time-cell"><span class="abs">' + esc(when.abs) + '</span>'
        + '<span class="rel">' + esc(when.rel) + '</span></td>'
        + '</tr>';
    }

    $('tbody').innerHTML = html.join('');

    var rest = rows.length - take.length;
    var more = $('more');
    if (rest > 0) {
      more.hidden = false;
      more.textContent = '已显示前 ' + MAX_RENDER + ' 条，还有 ' + rest + ' 条未显示（继续输入以收窄范围）';
    } else {
      more.hidden = true;
    }

    var empty = rows.length === 0;
    $('blank').hidden = !empty;
    if (empty) {
      if (all.length === 0) {
        $('blankTitle').textContent = '还没有导出记录';
        $('blankHint').textContent = '在弹窗或浮窗里导出一次，这里就会出现一行';
      } else {
        $('blankTitle').textContent = '没有匹配的记录';
        $('blankHint').textContent = '试试更短的关键词，或按 Esc 清空搜索';
      }
    }

    $('sHit').textContent = rows.length;
    $('sTotal').textContent = all.length;
    $('sCost').textContent = cost.toFixed(2);
  }

  /** 输入即搜：同一帧只算一次；拼音/五笔拼字过程中不检索，避免半成品拼音造成闪烁 */
  function bindSearch(input) {
    var scheduled = false;
    var composing = false;

    function run(v) {
      scheduled = false;
      render(v);
      $('searchBox').classList.toggle('has-val', !!v);
    }
    function schedule() {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(function () { run(input.value); });
    }

    input.addEventListener('compositionstart', function () { composing = true; });
    input.addEventListener('compositionend', function () { composing = false; schedule(); });
    input.addEventListener('input', function (e) {
      if (composing || e.isComposing) return;
      schedule();
    });
  }

  // ---------- 数据加载 ----------

  function load() {
    chrome.storage.local.get({ [KEY]: [] }).then(function (s) {
      applyList(s[KEY]);
      render($('q').value);
    }).catch(function (e) {
      console.warn('[wx-md] 读取导出记录失败', e);
      applyList([]);
      render('');
    });
  }

  // ---------- 事件 ----------

  bindSearch($('q'));

  $('q').addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      this.value = '';
      render('');
      $('searchBox').classList.remove('has-val');
    }
  });

  $('btnClearQuery').addEventListener('click', function () {
    $('q').value = '';
    render('');
    $('searchBox').classList.remove('has-val');
    $('q').focus();
  });

  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      $('q').focus();
      $('q').select();
    }
  });

  // 作者名点一下就按该作者筛：手打「尼恩」比点一下麻烦，而且容易打错字
  $('tbody').addEventListener('click', function (e) {
    var btn = e.target.closest('.author-btn');
    if (!btn) return;
    var author = btn.getAttribute('data-author') || '';
    if (!author) return;
    $('q').value = author;
    render(author);
    $('searchBox').classList.add('has-val');
    $('q').focus();
  });

  $('btnClear').addEventListener('click', function () {
    if (!all.length) return;
    if (!window.confirm('确定清空全部 ' + all.length + ' 条导出记录？此操作不可撤销。')) return;
    chrome.storage.local.set({ [KEY]: [] }).then(function () {
      applyList([]);
      render($('q').value);
    });
  });

  // 导出发生在别的页面（弹窗 / 浮窗 / 队列），记录页开着时要跟着变
  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local' || !changes[KEY]) return;
    applyList(changes[KEY].newValue);
    render($('q').value);
  });

  load();
  $('q').focus();
})();
