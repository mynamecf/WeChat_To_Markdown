/**
 * lib/history.js —— 导出记录的纯逻辑（存储形态、上限、去重、检索、高亮）
 *
 * 为什么单独成文件：background 只负责「导出成功后记一条」，history.js 页面只负责
 * 「读出来、筛、渲染」。两边共用同一份字段定义与上限规则，否则迟早出现
 * 「页面按 title 筛、记录里写的却是 name」这类不报错但结果错的漂移。
 *
 * 检索部分照搬 quick-search demo 的三条做法：
 *   1. 预建索引（字段拍平 + 每个字段单独小写串），检索时只做 indexOf；
 *   2. 空格分词 → 多词 AND，任一关键词不存在直接淘汰；
 *   3. 命中的词按字段权重打分，字段开头命中额外加权。
 * 页面侧再配「输入即搜 + rAF 合并 + 中文输入法保护」。
 */
var WXMD_HISTORY = (function () {
  'use strict';

  var STORAGE_KEY = 'exportHistory';

  // 上限：一条记约 200 字节，500 条约 100KB，远低于 storage.local 的配额。
  // 超出后丢最老的 —— 记录是「回看最近导过什么」，不是审计日志。
  var MAX_ENTRIES = 500;

  // 同一篇在 10 秒内重复导出只记一条：导出成功后再点一次、或队列与弹窗同时拿到
  // 同一篇时，不该出现两行一模一样的时间戳。
  var SAME_URL_COOLDOWN = 10000;

  // 权重：标题 > 作者 > 链接。「尼恩 MySQL」这种混合词要能同时命中作者与标题。
  var SEARCH_FIELDS = [
    { key: 'title', weight: 6 },
    { key: 'author', weight: 5 },
    { key: 'url', weight: 2 }
  ];

  /** 压空白、去首尾、按长度截断（记的是标题，不是文章正文） */
  function text(v, max) {
    if (v == null) return '';
    var s = String(v).replace(/[\s\u00a0]+/g, ' ').trim();
    if (max && s.length > max) s = s.slice(0, max - 1) + '…';
    return s;
  }

  /** 只收 http(s)：记录页会把 url 当链接渲染，别的协议一概不要 */
  function httpUrl(v) {
    var s = text(v, 2048);
    return /^https?:\/\//i.test(s) ? s : '';
  }

  /**
   * 把一条记录收敛成固定字段。
   * 读旧数据时也要过一遍：字段缺失、时间被写成字符串、mode 是别的东西，
   * 都不能让页面渲染出 "undefined"。
   */
  function normalize(entry) {
    if (!entry || typeof entry !== 'object') return null;
    var at = Number(entry.exportedAt);
    if (!isFinite(at) || at <= 0) at = Date.now();
    return {
      title: text(entry.title, 300),
      author: text(entry.author, 80),
      url: httpUrl(entry.url),
      exportedAt: at,
      mode: entry.mode === 'online' ? 'online' : 'download',
      file: text(entry.file, 300)
    };
  }

  /**
   * 追加一条，新的在最前；超上限丢最老。
   * 冷却期里同一篇直接返回原数组（引用不变），调用方据此跳过写盘。
   */
  function add(list, entry, now) {
    var base = Array.isArray(list) ? list : [];
    var rec = normalize(entry);
    if (!rec) return base;

    var t = typeof now === 'number' ? now : Date.now();
    var head = base[0];
    if (rec.url && head && head.url === rec.url
      && t - Number(head.exportedAt) < SAME_URL_COOLDOWN) {
      return base;
    }

    var arr = [rec].concat(base);
    if (arr.length > MAX_ENTRIES) arr.length = MAX_ENTRIES;
    return arr;
  }

  function pad(n, w) {
    var s = String(n);
    while (s.length < (w || 2)) s = '0' + s;
    return s;
  }

  /** 相对时间：只说到「刚刚 / N 分钟前 / N 小时前 / N 天前」，超过 30 天不再换算 */
  function relative(ts, now) {
    var diff = (typeof now === 'number' ? now : Date.now()) - Number(ts);
    if (!isFinite(diff) || diff < 0) diff = 0;
    var min = Math.floor(diff / 60000);
    if (min < 1) return '刚刚';
    if (min < 60) return min + ' 分钟前';
    var hr = Math.floor(min / 60);
    if (hr < 24) return hr + ' 小时前';
    var day = Math.floor(hr / 24);
    if (day < 30) return day + ' 天前';
    return Math.floor(day / 30) + ' 个月前';
  }

  /** 本地时间（与 md frontmatter 的 exported 同一时区口径） */
  function formatTime(ts, now) {
    var d = new Date(Number(ts));
    if (isNaN(d.getTime())) return { abs: '—', rel: '' };
    var abs = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
      + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    return { abs: abs, rel: relative(ts, now) };
  }

  // ---------- 检索 ----------

  function toText(v) {
    if (v == null) return '';
    if (Array.isArray(v)) return v.join(' ');
    return String(v);
  }

  /**
   * 预建索引。hay 用 \u0001 分隔各字段，避免「标题末尾 + 作者开头」拼出一个假命中。
   * @returns {{search:Function, setItems:Function, size:Function}}
   */
  function createSearch(items, fields) {
    var fieldList = (Array.isArray(fields) && fields.length) ? fields : SEARCH_FIELDS;
    var index = [];

    function build(list) {
      var src = Array.isArray(list) ? list : [];
      index = new Array(src.length);
      for (var i = 0; i < src.length; i++) {
        var it = src[i];
        var low = new Array(fieldList.length);
        for (var j = 0; j < fieldList.length; j++) {
          low[j] = toText(it && it[fieldList[j].key]).toLowerCase();
        }
        index[i] = { item: it, low: low, hay: low.join('\u0001') };
      }
      return api;
    }

    function search(query) {
      var q = String(query == null ? '' : query).trim().toLowerCase();
      if (!q) {
        var all = new Array(index.length);
        for (var a = 0; a < index.length; a++) all[a] = { item: index[a].item, score: 0 };
        return all;
      }

      var terms = q.split(/\s+/);
      var out = [];

      outer:
      for (var i = 0; i < index.length; i++) {
        var e = index[i];
        var score = 0;
        for (var t = 0; t < terms.length; t++) {
          var term = terms[t];
          if (e.hay.indexOf(term) < 0) continue outer;

          var best = 0;
          for (var f = 0; f < fieldList.length; f++) {
            if (e.low[f].indexOf(term) >= 0) {
              var w = fieldList[f].weight || 1;
              if (w > best) best = w;
            }
          }
          score += best * 10;
          // 字段开头命中再加权（「深」命中「深圳」优于命中「探深」）
          for (var g = 0; g < fieldList.length; g++) {
            if (e.low[g].indexOf(term) === 0) { score += 6; break; }
          }
        }
        out.push({ item: e.item, score: score });
      }

      // 同分保持原顺序（记录本来是新到旧，稳定排序才能保持时间序）
      out.sort(function (x, y) { return y.score - x.score; });
      return out;
    }

    var api = {
      search: search,
      setItems: build,
      size: function () { return index.length; }
    };
    return build(items);
  }

  /** 只要结果，不要分数（单测与「一次性的小列表」用） */
  function searchItems(items, query) {
    return createSearch(items).search(query).map(function (r) { return r.item; });
  }

  /** 把查询串拆成高亮用的词（与检索的分词规则必须一致，否则会出现「能搜到但不高亮」） */
  function splitTerms(query) {
    return String(query == null ? '' : query)
      .trim().toLowerCase().split(/\s+/).filter(Boolean);
  }

  // ---------- 高亮 ----------

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /**
   * 在原文上算命中区间 → 分段转义 → 套 <mark>。
   * 不能在转义后的 HTML 上直接做替换：`&` 会被转成 `&amp;`，坐标全乱。
   */
  function highlight(value, terms) {
    var s = String(value == null ? '' : value);
    if (!s) return '';
    if (!terms || !terms.length) return escapeHtml(s);

    var lower = s.toLowerCase();
    var ranges = [];
    for (var i = 0; i < terms.length; i++) {
      var t = terms[i];
      if (!t) continue;
      var from = 0, at;
      while ((at = lower.indexOf(t, from)) >= 0) {
        ranges.push([at, at + t.length]);
        from = at + t.length;
      }
    }
    if (!ranges.length) return escapeHtml(s);

    ranges.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    for (var k = 0; k < ranges.length; k++) {
      var last = merged[merged.length - 1];
      if (last && ranges[k][0] <= last[1]) {
        if (ranges[k][1] > last[1]) last[1] = ranges[k][1];
      } else {
        merged.push([ranges[k][0], ranges[k][1]]);
      }
    }

    var html = '', pos = 0;
    for (var m = 0; m < merged.length; m++) {
      html += escapeHtml(s.slice(pos, merged[m][0]))
        + '<mark>' + escapeHtml(s.slice(merged[m][0], merged[m][1])) + '</mark>';
      pos = merged[m][1];
    }
    return html + escapeHtml(s.slice(pos));
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    normalize: normalize,
    add: add,
    relative: relative,
    formatTime: formatTime,
    createSearch: createSearch,
    splitTerms: splitTerms,
    escapeHtml: escapeHtml,
    highlight: highlight
  };
})();
