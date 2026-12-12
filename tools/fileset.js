/**
 * tools/fileset.js —— 扩展运行必需的文件清单（build.js 与 pack.js 共用）
 *
 * 为什么单独一个文件：build.js（出 zip）和 pack.js（出 crx）各写一遍 INCLUDE，
 * 新增一个页面只改一处就会「zip 里有、crx 里没有」，而装上不报错、点开才 404。
 *
 * 进包的判断标准：manifest 引用的、页面 <link>/<script> 引用的、被上面两者间接引用的。
 * 不进包：tools / dist / version.json（更新服务端用）/ README / 测试。
 */

// 目录按整棵复制，目录内再按 EXCLUDE 剔除
const INCLUDE = [
  'manifest.json',
  'background.js', 'content.js', 'floating.js',
  'popup.html', 'popup.js',
  'options.html', 'options.js',
  'queue.html', 'queue.js',
  'history.html', 'history.js',
  'lib', 'icons'
];

// 仓库里保留、但不进包的文件
// icons/icon1024.png：商店列表与宣发用的原图（51 KB，占包体两成）
// icons/icon32.png  ：manifest 只声明 16/48/128，32 是旧图标集残留，运行时用不到
const EXCLUDE = new Set([
  'icons/icon1024.png',
  'icons/icon32.png'
]);

module.exports = { INCLUDE: INCLUDE, EXCLUDE: EXCLUDE };
