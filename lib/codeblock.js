/**
 * lib/codeblock.js —— 代码块整理（唯一实现）
 *
 * 为什么单独抽出来：
 *   公众号正文里的「代码块」有三套完全不同的 DOM 形态，处理逻辑横跨伪 pre 拆分、
 *   编辑器结构归一、行还原、关键字粘连修复四件事，混在 content.js 那 800 行里
 *   很难单独看、单独测。这里收敛成一个模块，入口只有 normalizeCodeBlocks()。
 *
 * 覆盖的五种形态：
 *   1. 等宽 <p> 成组（微信用 <p style="font-family:monospace"> 逐行排版）
 *      → 多个 <p> 合成一个 <pre><code>，行内 <br> 当换行；
 *   2. 编辑器导出型 <pre>（mdnice 等：<pre><span 工具栏/><code><span>行</span><br>…</code></pre>）
 *      → normalizeEditorPres() 整理成标准 <pre><code>；
 *   3. 伪 pre（微信用 <pre> 包普通段落）
 *      → unwrapFakePre() 拆回 <div>，不能当代码块；
 *   4. 空壳 pre（<pre><code> 里一个字的代码都没有，只有一张图）
 *      → unwrapEmptyPres() 拆开，否则整块变成空围栏、里面的图被吃掉；
 *   5. 假行内 code（<code> 里塞了多行文字 / 图片）
 *      → unwrapFakeCodes() 拆成普通文本，否则多行粘成一行、图片被包进反引号。
 *
 * 顺序敏感：normalizeEditorPres() 必须在 unwrapFakePre() 之前，
 *   否则「工具栏 span + code」这种两子节点的 pre 会被当成伪 pre 拆掉，
 *   代码退化成行内 code（整段粘一行、围栏消失）。
 *
 * 引入方式（两处都要加，缺一处导出时拿不到代码块整理）：
 *   - background.js : executeScript files 里，排在 content.js 之前
 *   - popup.js      : INJECT_FILES 里，同样位置
 *   用 var 声明，保证多文件 executeScript 注入时挂到同一个 isolated world 全局上。
 */
var WXMD_CODE = (function () {
  'use strict';

  // 等宽字体识别：命中即认为这段是代码（用于等宽 <p> 路径和代码块头部判定）
  var MONO_FONT_RE = /font-family[^;]*(monospace|consolas|courier|menlo|monaco|'sf mono'|'source code'|'fira code'|'jetbrains mono')/i;

  // 围栏语言里没有高亮意义的写法：不写 ```lang
  var NO_LANG_RE = /^(text|txt|plain|plaintext|code|none)$/i;

  // 代码容器里不可能出现的「正文 / 媒体」：出现在 <pre> / <code> 内部就说明是排版器误套的
  var NON_CODE_SEL = 'img, picture, svg, video, audio, iframe, canvas, table, '
    + 'p, div, section, article, blockquote, ul, ol, h1, h2, h3, h4, h5, h6';

  /** 拆掉元素本身、留下子节点（等价于 jQuery 的 unwrap） */
  function unwrapNode(el) {
    var parent = el.parentNode;
    if (!parent) return;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    parent.removeChild(el);
  }

  /**
   * 代码块整理总入口。
   * @param {Element} root 正文克隆节点（会被就地修改）
   * @param {Function} [log] 调试输出，缺省不打印
   */
  function normalizeCodeBlocks(root, log) {
    if (typeof log !== 'function') log = function () {};
    if (!root) return;

    log('pre before:', root.querySelectorAll('pre').length);

    // 先拆「空壳 pre」：排版器把图片塞进 <pre><code>（图片消息、部分 mdnice 模板），
    // 里面一个字的代码都没有。不先拆的话，Turndown 的围栏规则只取 code.textContent，
    // 图片被整块吞掉，输出一个空代码块 —— 图既没下载链路也没引用。
    var mediaPres = unwrapEmptyPres(root);
    if (mediaPres) log('empty pre unwrapped:', mediaPres);

    // 再拆「假行内 code」：<code> 里装多行文字（靠 <br> 分行）或图片，
    // 不拆会被 rules.code 把换行压成空格，五行代码粘成一行反引号。
    var fakeCodes = unwrapFakeCodes(root);
    if (fakeCodes) log('fake code unwrapped:', fakeCodes);

    // 先整理编辑器导出的 <pre>（mdnice 这类），必须在 unwrapFakePre 之前：
    // 它们的子节点是「工具栏 span + code」，两个子节点会被判成伪 pre 直接拆成 div，
    // 代码就退化成行内 `code`，换行和缩进全丢。
    var editorPres = normalizeEditorPres(root);
    log('editor pre normalized:', editorPres);

    // 微信官方代码块：<pre> 下「一行一个 <code>」，旁边还有一列空 <li> 画行号。
    // 排在 normalizeEditorPres 之后：那边只认「恰好一个 code」，见到多个会直接
    // 放行；若反过来先处理，整理后的标准 pre 会被 editorPres 再跑一遍，
    // 它拿不到语言标签就把刚设好的 language-xxx 删掉。
    // 必须排在 unwrapFakePre 之前 —— 多 code 的 pre 不满足 isRealCodeBlock
    // （唯一子节点是 CODE），会被当伪 pre 拆成 div，所有行退化成首尾相连的
    // 行内代码（`行1``行2`），围栏全丢。
    var snippetPres = normalizeSnippetPres(root);
    if (snippetPres) log('code-snippet pre normalized:', snippetPres);

    // 「行号列 + 代码列」的 flex 版 pre（mdnice / md2wechat 一类）：
    // pre 里没有 <code>，子节点是两个 section，必须在 unwrapFakePre 之前收掉，
    // 否则会被当伪 pre 拆成 div，行号列的 border-right 又被 normalizeQuotes
    // 认成引用块，输出一串「> 1」「> 2」，代码退化成普通段落。
    var numberedPres = normalizeLineNumberPres(root);
    if (numberedPres) log('line-number pre normalized:', numberedPres);

    unwrapFakePre(root);

    log('pre after unwrap:', root.querySelectorAll('pre').length);

    var doc = root.ownerDocument || document;
    root.querySelectorAll('pre').forEach(function (pre) {
      if (!pre.querySelector('code')) {
        var code = doc.createElement('code');
        while (pre.firstChild) code.appendChild(pre.firstChild);
        pre.appendChild(code);
      }
    });

    // 原实现只认 p 自身的 style 属性，所以这里先按 font-family 预筛，
    // 与后续 monoRe 判定完全等价，但候选集从「全部 p」降到「有字体的 p」。
    var allMonoPs = Array.prototype.filter.call(
      root.querySelectorAll('p[style*="font-family" i]'),
      function (p) {
        if (p.closest('pre')) return false;
        return MONO_FONT_RE.test(p.getAttribute('style') || '');
      }
    );
    log('monospace p:', allMonoPs.length);

    if (allMonoPs.length === 0) return;

    var grouped = new Map();
    allMonoPs.forEach(function (p) {
      var parent = p.parentElement;
      if (!parent) return;
      if (!grouped.has(parent)) grouped.set(parent, []);
      grouped.get(parent).push(p);
    });

    var contentContainers = [];
    grouped.forEach(function (ps, parent) {
      if (ps.length < 2) return;
      var direct = Array.from(parent.children);
      var monoPCount = 0;
      for (var i = 0; i < direct.length; i++) {
        var child = direct[i];
        var tag = child.tagName.toLowerCase();
        if (tag === 'p') {
          if (!MONO_FONT_RE.test(child.getAttribute('style') || '')) return;
          monoPCount++;
        } else if (tag === 'span' || tag === 'section' || tag === 'div') {
          if (child.textContent.trim()) return;
          if (child.querySelector('p, img, h1, h2, h3, h4, h5, h6')) return;
        } else {
          return;
        }
      }
      if (monoPCount < 2) return;
      contentContainers.push({ parent: parent, ps: ps });
    });

    log('code containers:', contentContainers.length);

    contentContainers.forEach(function (item) {
      var parent = item.parent;
      var ps = item.ps;
      if (!parent.parentNode) return;

      var langHint = '';
      var headerEl = null;
      var wrapper = parent.parentElement;
      if (wrapper && (wrapper.tagName === 'SECTION' || wrapper.tagName === 'DIV')) {
        var siblings = Array.from(wrapper.children);
        var idx = siblings.indexOf(parent);
        if (idx > 0) {
          var info = analyzeHeader(siblings[idx - 1], MONO_FONT_RE);
          if (info.isHeader) {
            langHint = info.lang;
            headerEl = siblings[idx - 1];
          }
        }
      }

      // <br> 是 void 元素，不贡献任何文本：一个 p 内用 br 分行的代码，
      // 直接读 textContent 会三行粘成一行且毫无分隔。必须先转成 \n 再按行拆分，
      // 否则行尾空白清理（[ \t]+$ 只匹配整串结尾）也一并失效。
      var lines = [];
      ps.forEach(function (p) {
        p.querySelectorAll('br').forEach(function (br) { br.replaceWith('\n'); });
        String(p.textContent || '')
          .replace(/\u00a0/g, ' ')
          .split('\n')
          .forEach(function (line) {
            lines.push(repairGluedKeywords(line.replace(/[ \t]+$/g, '')));
          });
      });
      while (lines.length && !lines[0].trim()) lines.shift();
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      if (lines.length === 0) return;

      var pre = doc.createElement('pre');
      var code = doc.createElement('code');
      if (langHint && !NO_LANG_RE.test(langHint)) {
        code.setAttribute('class', 'language-' + langHint);
      }
      code.textContent = lines.join('\n');
      pre.appendChild(code);

      if (headerEl && headerEl.parentNode) headerEl.remove();
      parent.replaceWith(pre);
    });
  }

  function isRealCodeBlock(pre) {
    var kids = pre.children;
    return kids.length === 1 && kids[0].tagName === 'CODE';
  }

  /**
   * 整理「微信官方代码块」型 <pre>：一行一个 <code>。
   *
   * 微信编辑器的代码块（`code-snippet` 那一套类名）导出成：
   *   <section class="code-snippet__fix">
   *     <ul class="code-snippet__line-index"><li></li><li></li>…</ul>   ← 行号列（空 li，编号靠 CSS 计数器）
   *     <pre data-lang="apache">
   *       <code><span>第一行</span></code>
   *       <code><span>第二行</span></code>       ← 一行一个 code，不是「一个 code 里多个 span」
   *     </pre>
   *   </section>
   *
   * 既有两条路径都接不住：
   *   - normalizeEditorPres 要求「除了 code 之外的子节点只有工具栏文案」，
   *     这里其余子节点是别的 code，文本既不是复制按钮也不是语言名 → 直接 return；
   *   - isRealCodeBlock 要求唯一子节点是 CODE，这里有 N 个 → 判伪 pre，
   *     被 unwrapFakePre 拆成 div，每行变成独立的行内代码，首尾相连：
   *     `pip install modelscope``modelscope download --model …`
   *
   * 判定：pre 的直接子元素 ≥2 个且**全部**是 <code>。混了别的标签就退回去，
   * 交给既有逻辑（可能是伪 pre，硬拆会丢正文）。
   *
   * @returns {number} 整理了多少个 pre（便于排查）
   */
  function normalizeSnippetPres(root) {
    var doc = root.ownerDocument || document;
    var count = 0;

    Array.from(root.querySelectorAll('pre')).forEach(function (pre) {
      var kids = Array.from(pre.children);
      if (kids.length < 2) return;                     // 单个 code 交给 normalizeEditorPres
      for (var i = 0; i < kids.length; i++) {
        if (kids[i].tagName !== 'CODE') return;
      }

      // 每个 code 当一行；code 内部若还有 <br> 分行，也一并展开
      var lines = [];
      kids.forEach(function (code) {
        extractCodeLines(code).forEach(function (line) { lines.push(line); });
      });
      while (lines.length && !lines[0].trim()) lines.shift();
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      // 合并之后才看得出「整块只有一条围栏行」——单看一个 code 是判断不出来的
      lines = stripStrayFenceLines(lines);
      if (!lines.length) return;

      var code = doc.createElement('code');
      // data-lang 是作者在编辑器里选的语言，属于原文信息，照搬当围栏语言
      var lang = (pre.getAttribute('data-lang') || '').trim();
      if (lang && !NO_LANG_RE.test(lang)) code.setAttribute('class', 'language-' + lang.toLowerCase());
      code.textContent = lines.join('\n');

      dropGutter(pre);
      pre.textContent = '';          // 清掉 N 个行 code，只留整理后的一个
      pre.appendChild(code);
      count++;
    });

    return count;
  }

  /**
   * 删掉代码块旁边的行号列：`<ul>` 里全是空的 `<li>`（编号由 CSS counter 画，
   * 文本层一个字都没有）。留着会被 Turndown 当成一个空列表输出。
   * 只认「空 li」的兄弟 ul —— 有文字的列表是正文，不能碰。
   */
  function dropGutter(pre) {
    var box = pre.parentElement;
    if (!box) return;
    Array.from(box.children).forEach(function (el) {
      if (el === pre || el.tagName !== 'UL') return;
      var lis = Array.from(el.children);
      if (!lis.length) return;
      for (var i = 0; i < lis.length; i++) {
        if (lis[i].tagName !== 'LI' || textOf(lis[i])) return;
      }
      el.remove();
    });
  }

  /**
   * 整理「编辑器导出型」<pre>。
   *
   * mdnice 一类编辑器导出的代码块长这样：
   *   <pre data-tool="mdnice编辑器">
   *     <span class="wx_imgbc_placeholder" style="height:30px;background-image:..."></span>  ← 工具栏
   *     <code><span>行1</span><span><br></span><span>行2</span>…</code>
   *   </pre>
   *
   * 三个坑，都会让代码块完全失真：
   *   1. 工具栏 span 排在 code 前面：Turndown 取 node.firstChild.textContent 当代码，
   *      只能拿到空串，于是输出一个空代码块；
   *   2. pre 有两个子元素，isRealCodeBlock 判为 false，会被 unwrapFakePre 拆成 div，
   *      代码退化成行内 `code`（整段粘成一行，围栏也没了）；
   *   3. 换行靠 <br>、缩进靠 &nbsp;（\u00a0）：textContent 既不认 br 也不认缩进。
   *
   * 所以这里把 code 内部按行重建成纯文本、删掉工具栏等一切非 code 子节点，
   * 让它变成一个标准的 <pre><code>，后面的围栏输出就走通用逻辑。
   *
   * @returns {number} 整理了多少个 pre（便于排查）
   */
  function normalizeEditorPres(root) {
    // 工具栏上的复制按钮文案（直接丢掉）/ 语言名（当围栏语言）/ 没有高亮意义的「语言」
    var COPY_LABEL_RE = /^(复制|复制代码|代码复制|拷贝|copy|copy code|copie|code)$/i;
    var LANG_LABEL_RE = /^[A-Za-z][\w+#.\-]{0,19}$/;

    var count = 0;
    Array.from(root.querySelectorAll('pre')).forEach(function (pre) {
      var code = pre.querySelector('code');
      // 只处理「code 是 pre 的直接子节点」：更深的嵌套（pre > p > code）说明这里面
      // 混了正文，硬拆会把父节点里的文字一起删掉，交给后面的通用逻辑处理
      if (!code || code.parentNode !== pre) return;

      // 必须恰好一个 code：多个 code 是微信官方代码块（一行一个 code）的形态，
      // 由 normalizeSnippetPres 处理。这里若接手，会把第一个 code 留下、其余当
      // 「工具栏文案」删掉，行全丢。
      var codeKids = Array.from(pre.children).filter(function (el) { return el.tagName === 'CODE'; });
      if (codeKids.length !== 1 || codeKids[0] !== code) return;

      // 同级子节点：工具栏（有的只放背景图，有的写着「复制代码」，有的干脆是语言名）。
      // 只允许「空文字 / 复制类按钮 / 语言名」这三种，出现别的内容就说明这里混了正文，
      // 不做整理，免得把正文一起删掉。
      var extras = Array.from(pre.children).filter(function (el) { return el !== code; });
      var labels = [];
      for (var i = 0; i < extras.length; i++) {
        var t = (extras[i].textContent || '').trim();
        if (!t) continue;
        if (COPY_LABEL_RE.test(t)) continue;
        if (!LANG_LABEL_RE.test(t)) return;
        labels.push(t);
      }

      var lines = extractCodeLines(code);
      if (lines.length === 0) return;

      // 工具栏写了语言名（Java / Python…）就顺手当围栏语言，txt/text/plain 不算
      var lang = null;
      for (var j = 0; j < labels.length; j++) {
        if (!NO_LANG_RE.test(labels[j])) { lang = labels[j]; break; }
      }
      if (lang) code.setAttribute('class', 'language-' + lang.toLowerCase());
      else if (code.getAttribute('class')) code.removeAttribute('class');

      pre.textContent = '';          // 清掉工具栏、背景图等装饰节点
      code.textContent = lines.join('\n');
      pre.appendChild(code);         // 重新挂回，pre 只剩一个 code 子节点
      count++;
    });
    return count;
  }

  /**
   * 整理「行号列 + 代码列」两栏的 <pre>。
   *
   * mdnice / md2wechat 一类排版器把代码块画成 flex 两栏，外面仍然套着 <pre>：
   *   <section 标题栏：红黄绿三个圆点>
   *   <section style="background:#0d1117;font-family:monospace">
   *     <pre>
   *       <section style="display:flex">
   *         <section style="border-right:1px solid …; user-select:none">   ← 行号列
   *           <section><span>1</span></section> … <section><span>8</span></section>
   *         </section>
   *         <section style="flex:1 1 auto">                                ← 代码列
   *           <section><span>第一行</span><span><br></span>…</section>
   *         </section>
   *       </section>
   *     </pre>
   *   </section>
   *
   * pre 里没有 <code>，直接子节点是 section，isRealCodeBlock 判 false，
   * 于是被 unwrapFakePre 当伪 pre 拆成 div —— 拆完之后两个后果：
   *   1. 行号列的 border-right 命中 normalizeQuotes，整列变成引用块，
   *      输出一串「> 1」「> 2」…「> 8」；
   *   2. 代码列退化成普通段落，<br> 变成 markdown 硬换行（行尾两个空格），
   *      围栏一块都没有。
   *
   * 这里把行号列摘掉、代码列按行还原，写成标准 <pre><code>，围栏与缩进一起回来。
   *
   * 判定要求三条同时成立，避免把「左栏数字、右栏说明」的普通表格型排版误认成代码：
   *   - 左栏每个子元素都是纯数字（1~4 位）；
   *   - 左栏带 user-select:none 或 border-right（行号列的两个典型标志）；
   *   - 右栏有文字。
   *
   * @returns {number} 整理了多少个 pre（便于排查）
   */
  function normalizeLineNumberPres(root) {
    var doc = root.ownerDocument || document;
    var count = 0;

    Array.from(root.querySelectorAll('pre')).forEach(function (pre) {
      // 已经有 code 的是别的形态，交给既有两条路径（编辑器 pre / 真代码块）
      if (pre.querySelector('code')) return;

      var left = null;
      var right = null;
      var sections = pre.querySelectorAll('section');
      for (var i = 0; i < sections.length; i++) {
        if (!isLineNumberColumn(sections[i])) continue;
        var next = sections[i].nextElementSibling;
        if (!next || !textOf(next)) continue;
        left = sections[i];
        right = next;
        break;
      }
      if (!left || !right) return;

      var lines = extractCodeLines(right);
      if (lines.length === 0) return;

      // 行号列只是视觉辅助，不进正文；直接摘掉，免得它的数字混进代码
      if (left.parentNode) left.parentNode.removeChild(left);

      var code = doc.createElement('code');
      code.textContent = lines.join('\n');
      // 清掉 flex 容器、标题栏残留，pre 只剩一个 code 子节点
      pre.textContent = '';
      pre.appendChild(code);
      count++;
    });

    return count;
  }

  /** 行号列判定：全是纯数字的短子元素 + user-select:none 或 border-right */
  function isLineNumberColumn(el) {
    if (!el || el.tagName !== 'SECTION' || !el.children.length) return false;
    var style = el.getAttribute('style') || '';
    if (!/user-select\s*:\s*none/i.test(style) && !/border-(right|left)\s*:/i.test(style)) return false;
    // 行号列本身不会有几百个字；有正文就是别的排版
    if (textOf(el).length > 40) return false;
    for (var i = 0; i < el.children.length; i++) {
      if (!/^\d{1,4}$/.test((el.children[i].textContent || '').trim())) return false;
    }
    return true;
  }

  /**
   * 把一个代码容器（<code> / <pre> / <p>）的结构还原成「一行一条」的纯文本：
   * <br> 与块级子元素都算换行，&nbsp; 还原成普通空格，行尾空白去掉。
   */
  function extractCodeLines(root) {
    var lines = [];
    var buf = '';

    var pushLine = function () {
      lines.push(repairGluedKeywords(
        buf.replace(/\u00a0/g, ' ').replace(/[ \t]+$/g, '')
      ));
      buf = '';
    };

    (function walk(node) {
      var kids = node.childNodes;
      for (var i = 0; i < kids.length; i++) {
        var child = kids[i];
        if (child.nodeType === 3) {
          buf += child.nodeValue;
          continue;
        }
        if (child.nodeType !== 1) continue;
        var tag = child.tagName;
        if (tag === 'BR') { pushLine(); continue; }
        if (tag === 'IMG' || tag === 'SVG' || tag === 'SCRIPT' || tag === 'STYLE') continue;
        if (/^(P|DIV|SECTION|LI|TR|H[1-6]|BLOCKQUOTE)$/.test(tag)) {
          // 少数编辑器用块级元素分行，前后都要断开
          if (buf) pushLine();
          walk(child);
          if (buf) pushLine();
          continue;
        }
        walk(child);   // 行内 span 等：继续往下找 <br>
      }
    })(root);

    if (buf) pushLine();

    // 首尾空行去掉；中间的空行保留（代码里的空行有意义）
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return stripStrayFenceLines(stripLineCounterLeak(lines));
  }

  // 作者把 Markdown 代码块连围栏一起粘进编辑器时，代码内容的第一行会多出一条
  // 「```」。它后面没有配对的闭合围栏（整块只有这一条），说明是粘贴残留而不是
  // 内容 —— 而且三反引号围栏允许闭合行缩进 0~3 个空格，这条会直接把导出结果
  // 提前闭合，后面半篇都变成正文。
  //
  // 只处理「整块恰好一条围栏行，且位于首行或末行」的情形：代码里真的嵌了一段
  // 完整的 Markdown 示例时，围栏是成对的（开口那种通常还带语言，如 ```js），
  // 只要块里还有别的围栏行就不算残留 —— 那种情况交给围栏长度自适应处理。
  var FENCE_ONLY_RE = /^[ \t]{0,3}`{3,}[ \t]*$/;
  var FENCE_LINE_RE = /^[ \t]{0,3}`{3,}/;

  function stripStrayFenceLines(lines) {
    if (lines.length < 2) return lines;
    var fenceish = 0;
    var only = -1;
    for (var i = 0; i < lines.length; i++) {
      if (!FENCE_LINE_RE.test(lines[i])) continue;
      fenceish++;
      if (FENCE_ONLY_RE.test(lines[i])) only = i;
    }
    if (fenceish !== 1 || only < 0) return lines;
    if (only !== 0 && only !== lines.length - 1) return lines;
    lines.splice(only, 1);
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines;
  }

  // 行号列的 CSS `counter(line)` 被序列化成正文后留在代码首行的残渣：
  // 首尾字符被吃掉，只剩「ounter(line」重复 N 次，最后再补一个「line」。
  // 真实代码不可能以这段序列开头，所以命中即删（带 c 的 `counter(line)` 调用不受影响）。
  var LINE_COUNTER_LEAK_RE = /^(?:ounter\s*\(\s*line)+/;

  function stripLineCounterLeak(lines) {
    if (!lines.length) return lines;
    var m = LINE_COUNTER_LEAK_RE.exec(lines[0]);
    if (!m) return lines;
    var rest = lines[0].slice(m[0].length);
    // 最后一行只序列化出「line」，紧跟着才是真正的第一行代码
    if (rest.slice(0, 4) === 'line') rest = rest.slice(4);
    lines[0] = rest;
    return lines;
  }

  // 部分编辑器导出时会把「关键字 + 关键字」之间的空格吃掉（publicclass / publicinterface，
  // 以及类名后直接接 implements / extends），源码层面已经丢了，只能按组合补回来。
  // 只认「两个保留字相邻」和「字母 + implements/extends + 空格」这两种：
  // 不动「关键字 + 标识符」（staticMap / publicKey 可能是正常变量名）。
  function repairGluedKeywords(line) {
    return line
      .replace(/(public|private|protected|static|final|abstract)(class|interface|enum|void)\b/g, '$1 $2')
      .replace(/([A-Za-z])(implements|extends)(?=\s)/g, '$1 $2');
  }

  /**
   * 剥离伪 pre（微信用 pre 包裹普通段落）。
   * 逆序遍历一遍即可：内层先处理完，外层再处理时结构已稳定，
   * 不需要原来的「最多 20 轮全树扫描」。
   */
  function unwrapFakePre(root) {
    var pres = Array.from(root.querySelectorAll('pre')).reverse();
    for (var i = 0; i < pres.length; i++) {
      var pre = pres[i];
      if (!pre.parentNode || isRealCodeBlock(pre)) continue;
      var doc = pre.ownerDocument || document;
      var div = doc.createElement('div');
      while (pre.firstChild) div.appendChild(pre.firstChild);
      pre.parentNode.replaceChild(div, pre);
    }
  }

  /**
   * 拆掉「空壳」<pre>：一个字都没有的代码容器。
   *
   * 排版器（以及微信「图片消息」模板）经常把图片塞进层层嵌套的
   *   <pre><code><pre><code><section><img></section>…
   * 这种容器里一个字的代码都没有，但 Turndown 的围栏规则只看
   * `node.firstChild.textContent`，子节点根本不遍历 ——
   * 结果就是输出一个空围栏（```\n\n```），里面的图片彻底消失，
   * 而图片其实已经计进 imageList（白下一张没人引用的图）。
   *
   * 处理：
   *   - 空壳里带图片等媒体 → 拆成 <div>，让媒体回到普通流（图片照常导出）；
   *   - 纯空壳（连媒体也没有）→ 直接删，免得留一堆空行。
   * 有正文文字的 pre 一律不动，那是真代码块，拆了会丢内容。
   *
   * @returns {number} 处理了多少个 pre（便于排查）
   */
  function unwrapEmptyPres(root) {
    var count = 0;
    var pres = Array.from(root.querySelectorAll('pre')).reverse();   // 由内向外
    for (var i = 0; i < pres.length; i++) {
      var pre = pres[i];
      if (!pre.parentNode) continue;
      if (textOf(pre)) continue;

      if (pre.querySelector(NON_CODE_SEL)) {
        var doc = pre.ownerDocument || document;
        var div = doc.createElement('div');
        while (pre.firstChild) div.appendChild(pre.firstChild);
        pre.parentNode.replaceChild(div, pre);
      } else {
        pre.remove();
      }
      count++;
    }
    return count;
  }

  /**
   * 拆掉「假行内 code」：不在 <pre> 里、但内容根本不是行内代码的 <code>。
   *
   * 这篇《交易中台》里作者的写法是：
   *   <p><span>if (业务线 == "母婴电商") {</span><code><br>走快递履约<br>} else if …</code></p>
   * 即「第一行普通文字 + 后几行套在 <code> 里靠 <br> 分行」。Turndown 的
   * rules.code 会把换行压成空格（`.replace(/\r?\n|\r/g, ' ')`），五行粘成一行、
   * 外面再糊一对反引号 —— 读者看到的就是一坨看不懂的行内代码。
   * 它既不是代码块也不是引用，就是普通文本，所以这里拆掉 code 标签本身，
   * 让 <br> 回到段落里，由 Turndown 的 lineBreak 规则输出正常换行。
   *
   * 判定（任何一条命中就拆）：
   *   - 内含图片 / 表格 / 块级元素 —— 行内 code 里不可能有这些；
   *   - 内含 <br> 后还能拆出 ≥2 行文字 —— 多行内容不是行内代码；
   *   - 一个字都拆不出来 —— 纯噪音（常见是 `<code><span><br></span></code>`，
   *     导出后变成一行只含空格的「`   `」），直接删。
   *
   * 真正的单行行内 `<code>foo</code>` 不受影响。
   *
   * @returns {number} 处理了多少个 code（便于排查）
   */
  function unwrapFakeCodes(root) {
    var count = 0;
    var codes = Array.from(root.querySelectorAll('code')).reverse();   // 由内向外
    for (var i = 0; i < codes.length; i++) {
      var code = codes[i];
      if (!code.parentNode) continue;
      if (code.closest('pre')) continue;          // 真代码块内部不动

      if (code.querySelector(NON_CODE_SEL)) {
        unwrapNode(code);
        count++;
        continue;
      }

      var lines = extractCodeLines(code);
      if (lines.length === 0) {
        code.remove();
        count++;
      } else if (lines.length > 1) {
        // 拆之前把 &nbsp; 还原成普通空格：多行文本里的缩进用 nbsp 时，
        // 拆出来会以 \u00a0 形式留在 Markdown 里（看不到、但影响搜索与缩进）
        normalizeNbsp(code);
        unwrapNode(code);
        count++;
      }
    }
    return count;
  }

  /** 元素内可读文字（去掉空白与 &nbsp;），用来判断「是不是空的」 */
  function textOf(el) {
    return String(el.textContent || '').replace(/\u00a0/g, ' ').trim();
  }

  /** 把子树里的 &nbsp; 换成普通空格 */
  function normalizeNbsp(el) {
    var walker = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */, null);
    var node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue.indexOf('\u00a0') >= 0) {
        node.nodeValue = node.nodeValue.replace(/\u00a0/g, ' ');
      }
    }
  }

  /**
   * 判断等宽 <p> 代码块上方的「头部条」是否是语言标签行。
   * 用来给围栏补 language-xxx；不是头部就返回 false，不会误删正文。
   */
  function analyzeHeader(el, monoRe) {
    if (!el || (el.tagName !== 'SECTION' && el.tagName !== 'DIV')) {
      return { isHeader: false, lang: '' };
    }
    if (el.querySelector('p')) return { isHeader: false, lang: '' };
    if (el.textContent.trim().length > 40) return { isHeader: false, lang: '' };

    var hasDots = el.querySelector('span[style*="border-radius"]');
    var lang = '';
    var spans = el.querySelectorAll('span');
    for (var i = 0; i < spans.length; i++) {
      var sp = spans[i];
      var style = sp.getAttribute('style') || '';
      var t = (sp.textContent || '').trim();
      if (!t) continue;
      if (!monoRe.test(style)) continue;
      if (t.length > 20) continue;
      if (!/^[\w\-+#.]+$/.test(t)) continue;
      if (/^\.+$/.test(t)) continue;
      lang = t;
      break;
    }

    return (hasDots || lang) ? { isHeader: true, lang: lang } : { isHeader: false, lang: '' };
  }

  // 对外只留唯一入口；识别与修复各步在本模块内部按顺序调用
  return {
    normalizeCodeBlocks: normalizeCodeBlocks
  };
})();
