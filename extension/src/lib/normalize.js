// 检索用规范化。只用于建索引和比较；界面展示始终保留原始文字。

export const LANGS = ['zh', 'en', 'de'];

const DASHES = /[‐-―−\-_/]+/g;
const SPACES = /\s+/g;

// 英文/德文：小写、去变音（ä→a）、ß→ss、连字符与斜杠视作空格。
export function normLatin(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(DASHES, ' ')
    .replace(/[“”"'‘’`´.,;:!?()[\]{}]/g, ' ')
    .replace(SPACES, ' ')
    .trim();
}

// 德语转写形式（Schaedel → schadel），使 ae/oe/ue 输入也能命中 ä/ö/ü 词条。
export function foldGermanDigraphs(normed) {
  return normed.replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u');
}

// 中文：全角转半角、去空白、统一括号与连字符，保留汉字本身。
export function normZh(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(SPACES, '')
    .replace(DASHES, '-')
    .toLowerCase();
}

export function norm(text, lang) {
  return lang === 'zh' ? normZh(text) : normLatin(text);
}

export function tokenize(normed) {
  return normed ? normed.split(' ') : [];
}

// 有限编辑距离（超过 max 立即返回 max+1），用于小范围模糊匹配。
// 只计算对角线 ±max 的带状区域（Ukkonen），复杂度 O(n·max)。
export function boundedLevenshtein(a, b, max = 2) {
  if (a === b) return 0;
  const n = a.length, m = b.length;
  if (Math.abs(n - m) > max) return max + 1;
  const INF = max + 1;
  let prev = new Array(m + 1).fill(INF);
  for (let j = 0; j <= Math.min(m, max); j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    const cur = new Array(m + 1).fill(INF);
    const lo = Math.max(1, i - max), hi = Math.min(m, i + max);
    if (i <= max) cur[0] = i;
    let rowMin = cur[0];
    for (let j = lo; j <= hi; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1));
      cur[j] = v > INF ? INF : v;
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return INF;
    prev = cur;
  }
  return prev[m];
}

export function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isCjk(ch) {
  return /[㐀-鿿豈-﫿]/.test(ch);
}
