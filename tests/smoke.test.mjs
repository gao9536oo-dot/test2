#!/usr/bin/env node
// 零依赖冒烟测试:node tests/smoke.test.mjs
// 只依赖 Node 标准库,不需要浏览器、不需要 npm install。
//
// 守的是三类真出过的问题:
//   1) 标记标签不闭合 / 错位        → 页面结构坏掉
//   2) JS 里 $('id') 取了未声明的 id → 静默 null,运行到某一步才炸
//   3) 游戏写的 localStorage key 与大厅读的 key 名不一致 → 纪录永远显示"尚无记录"
//      (本次开发就在 star-drift-game.html 上踩到过:源文件是 star_drift_best_score_v1)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const exists = (f) => fs.existsSync(path.join(ROOT, f));

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✔ ${label}${extra ? '  → ' + extra : ''}`); }
  else { fail++; console.log(`  ✘ FAIL ${label}${extra ? '  → ' + extra : ''}`); }
};

const PAGES = ['index.html', 'game.html', 'game-2048.html', 'game-memory.html', 'game-reaction.html'];
const VOID = new Set(['meta', 'link', 'br', 'img', 'input', 'hr', 'source', 'area', 'base', 'col', 'embed', 'track', 'wbr']);

// 把 <script>/<style> 整块摘掉,否则 `i < SIZE` 这类比较运算符会被当成标签起点
const stripRaw = (html) => html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

// 只认引号外的 '>' ,这样 <link href="data:image/svg+xml,<svg …>"> 不会被切错
function* tags(html) {
  let i = 0;
  while (i < html.length) {
    if (html[i] !== '<') { i++; continue; }
    if (html.startsWith('<!--', i)) { const j = html.indexOf('-->', i); i = j < 0 ? html.length : j + 3; continue; }
    let j = i + 1, closing = false;
    if (html[j] === '/') { closing = true; j++; }
    let name = '';
    while (j < html.length && /[-\w]/.test(html[j])) name += html[j++];
    if (!name) { i++; continue; }
    let attrs = '';
    while (j < html.length) {
      const c = html[j];
      if (c === '"' || c === "'") { attrs += c; j++; while (j < html.length && html[j] !== c) attrs += html[j++]; attrs += html[j++] || ''; continue; }
      if (c === '>') break;
      attrs += c;                       // 必须累积,否则收不到 '/>' 里的斜杠,SVG 自闭合标签会被误判
      j++;
    }
    yield { name: name.toLowerCase(), attrs, closing, selfClose: /\/\s*$/.test(attrs) };
    i = j + 1;
  }
}

function checkBalance(file, html) {
  const stack = [];
  const errs = [];
  for (const t of tags(stripRaw(html))) {
    if (t.closing) {
      if (!stack.length) { errs.push(`多余的 </${t.name}>`); continue; }
      if (stack[stack.length - 1] !== t.name) { errs.push(`期待 </${stack[stack.length - 1]}> 却遇到 </${t.name}>`); stack.pop(); }
      else stack.pop();
    } else if (!VOID.has(t.name) && !t.selfClose) stack.push(t.name);
  }
  if (stack.length) errs.push('未闭合:' + stack.join(','));
  return errs;
}

const declaredIds = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const usedIds = (html) => new Set([
  ...[...html.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]),
  ...[...html.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]),
]);

// 各游戏实际写进 localStorage 的键。动态拼接的键在这里声明成「词干 + 后缀」,
// 这张表就是游戏与大厅之间的契约:任何一侧改名而没同步另一侧,这里就会红。
const DYNAMIC_KEYS = {
  'neonSnakeBest_': ['wall', 'wrap'],           // game.html: 穿墙/实墙分开记
  'memoryBest_': ['4x4', '4x6'],                // game-memory.html: 按难度分开记
};
const GAME_FILES = ['game.html', 'game-2048.html', 'game-memory.html', 'game-reaction.html', 'star-drift-game.html'];

function keysProduced(file) {
  const src = read(file);
  const out = new Set([...src.matchAll(/['"]([A-Za-z][A-Za-z0-9_]{4,})['"]/g)].map((m) => m[1]));
  for (const [stem, suffixes] of Object.entries(DYNAMIC_KEYS))
    if (src.includes(`'${stem}'`)) suffixes.forEach((s) => out.add(stem + s));
  return out;
}

function keysConsumedByHub() {
  const src = read('index.html');
  const block = src.match(/const GAMES = \[([\s\S]*?)\n  \];/);
  if (!block) return null;
  const lists = [...block[1].matchAll(/(?:keys|extra):\s*\[([^\]]*)\]/g)];
  const out = new Set();
  lists.forEach((l) => [...l[1].matchAll(/'([^']+)'/g)].forEach((k) => out.add(k[1])));
  return out;
}

console.log('\n【A】文件存在');
PAGES.concat(['star-drift-game.html', 'promo.html', 'landing.html']).forEach((f) =>
  ok(f, exists(f), exists(f) ? (read(f).length / 1024).toFixed(1) + 'KB' : '缺失'));

console.log('\n【B】标记结构与 id 引用');
PAGES.concat(['star-drift-game.html']).filter(exists).forEach((f) => {
  const html = read(f);
  const errs = checkBalance(f, html);
  const declared = declaredIds(html), used = usedIds(html);
  const missing = [...used].filter((id) => !declared.has(id));
  ok(`${f} 标签闭合`, errs.length === 0, errs.join(' / ') || '无异常');
  ok(`${f} JS 引用的 id 均已声明`, missing.length === 0,
    `声明 ${declared.size} 个 / 引用 ${used.size} 个${missing.length ? ' / 缺:' + missing.join(',') : ''}`);
});

console.log('\n【C】localStorage key 契约(游戏写入 ↔ 大厅读取)');
const hubKeys = keysConsumedByHub();
ok('index.html 能解析出 GAMES 的 key 清单', hubKeys !== null && hubKeys.size > 0, hubKeys ? [...hubKeys].join(', ') : '解析失败');
if (hubKeys) {
  const producers = new Map();
  GAME_FILES.filter(exists).forEach((f) => keysProduced(f).forEach((k) => producers.set(k, f)));
  [...hubKeys].forEach((k) => ok(`大厅读到的 "${k}" 有游戏真的在写`, producers.has(k), producers.get(k) || '没人写这个 key ← 纪录会永远空白'));
}

console.log(`\n结果:${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
