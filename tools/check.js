#!/usr/bin/env node
/**
 * tools/check.js —— 全仓语法校验
 *
 * 以前是在 package.json 里手写一长串 node --check 文件名，
 * 新增一个 lib 模块忘了加进去就永远不校验（而它恰恰最容易写错）。
 * 现在改成遍历：仓库里每个 .js 都过一遍 --check，跳过 .git / dist / node_modules。
 *
 * 用法：npm run check
 * 退出码：全部通过为 0，有文件报错为 1（CI 可直接用）
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['.git', 'dist', 'node_modules']);

function walk(dir, out) {
  for (const name of fs.readdirSync(dir).sort()) {
    const abs = path.join(dir, name);
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(abs, out);
    } else if (name.endsWith('.js')) {
      out.push(abs);
    }
  }
  return out;
}

const files = walk(ROOT, []);
const failed = [];

for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (e) {
    const msg = String(e.stderr || e.message).split('\n').slice(0, 6).join('\n');
    failed.push({ file: path.relative(ROOT, file), msg });
  }
}

if (failed.length) {
  for (const f of failed) console.error('✗ ' + f.file + '\n' + f.msg + '\n');
  console.error('语法错误：' + failed.length + ' / ' + files.length + ' 个文件');
  process.exit(1);
}

console.log('✓ 语法校验通过：' + files.length + ' 个 js 文件');
