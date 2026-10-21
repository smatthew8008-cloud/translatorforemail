// 事实保留校验：型号/货号、数字、货币。只做提示与阻止“一键应用”，不自动改写。

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  januar: 1, jänner: 1, februar: 2, märz: 3, maerz: 3, juni: 6, juli: 7, oktober: 10, dezember: 12, mai: 5
};

const CURRENCIES = [
  { code: 'EUR', re: /€|\bEUR\b|\bEuro\b|欧元/i },
  { code: 'USD', re: /\$|\bUSD\b|\bUS-?Dollar\b|美元/i },
  { code: 'CNY', re: /¥|￥|\bCNY\b|\bRMB\b|人民币|(?<![欧美日港英澳加韩台])元(?!素)/i },
  { code: 'GBP', re: /£|\bGBP\b|英镑/i },
  { code: 'CHF', re: /\bCHF\b|瑞士法郎/i }
];

// 型号/货号：同时含字母和数字的连续片段（允许 - / . 连接），如 ABC-1234、REF 12-345 中的 12-345 视为数字组合。
// 只看拉丁字母与数字，因此“型号XH-200”这类与汉字紧挨的写法也能识别。
const CODE_RE = /(?<![A-Za-z0-9])(?=[A-Za-z0-9\-/.]*[A-Za-z])(?=[A-Za-z0-9\-/.]*[0-9])[A-Za-z0-9](?:[A-Za-z0-9\-/.]*[A-Za-z0-9])?(?![A-Za-z0-9])/g;

export function extractCodes(text) {
  const out = [];
  for (const m of String(text).matchAll(CODE_RE)) {
    const s = m[0];
    if (/[㐀-鿿]/.test(s)) continue;           // 中文与数字混排（如“3个”）不是型号
    if (/^\d+(st|nd|rd|th|mm|cm|ml|kg|g|m|h|x)$/i.test(s)) continue; // 序数与常见单位
    if (/^[⟦⟧]/.test(s)) continue;
    out.push(s);
  }
  return out;
}

// 德语以“.”分千位、“,”作小数点；英文/中文相反。
function parseNumber(s, lang) {
  if (lang === 'de') {
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) return Number(s.replace(/\./g, '').replace(',', '.'));
    return Number(s.replace(',', '.'));
  }
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ''));
  return Number(s.replace(',', '.'));
}

// 数字单词（“2 个产品” → “two products” / “zwei Produkte”）。只用于认可原文数字在译文中以单词出现，
// 不把译文里的单词当作“新增数字”，避免 “one of the leading …” 之类误报。
const NUMBER_WORDS = {
  en: ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'],
  de: ['null', 'eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'elf', 'zwölf']
};
const EXTRA_WORDS = { en: { twenty: 20, thirty: 30, fifty: 50, hundred: 100, dozen: 12, first: 1, second: 2, third: 3, single: 1, both: 2 },
  de: { ein: 1, eine: 1, einen: 1, einem: 1, einer: 1, zwanzig: 20, dreißig: 30, fünfzig: 50, hundert: 100, erste: 1, ersten: 1, zweite: 2, beide: 2, beiden: 2 } };

export function numberWordValues(text, lang) {
  const words = NUMBER_WORDS[lang];
  if (!words) return new Set();
  const out = new Set();
  for (const m of String(text).toLowerCase().matchAll(/[a-zäöüß]+/g)) {
    const i = words.indexOf(m[0]);
    if (i >= 0) out.add(i);
    else if (EXTRA_WORDS[lang][m[0]] != null) out.add(EXTRA_WORDS[lang][m[0]]);
  }
  return out;
}

// 中文数字（两个、三套、十二周）→ 数值集合，用于认可译文中以阿拉伯数字出现的数量。
export function zhNumeralValues(text) {
  const D = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const out = new Set();
  for (const m of String(text).matchAll(/[零一二两三四五六七八九十]+/g)) {
    const s = m[0];
    let v;
    if (s === '十') v = 10;
    else if (s.includes('十')) {
      const [a, b] = s.split('十');
      v = (a ? D[a] ?? NaN : 1) * 10 + (b ? D[b] ?? NaN : 0);
    } else v = s.length === 1 ? D[s] : NaN;
    if (Number.isFinite(v)) out.add(v);
  }
  return out;
}

export function extractNumbers(text, lang) {
  let t = String(text);
  if (lang === 'en' || lang === 'de') {
    // 英文月份只认首字母大写（避免 “we may” 被当成 5 月）；德语名词本就大写。
    t = t.replace(/\b([A-Za-zäÄ]+)\b/g, (w) => {
      const n = /^[A-ZÄ]/.test(w) ? MONTHS[w.toLowerCase()] : undefined;
      return n ? ` ${n} ` : w;
    });
  }
  const nums = [];
  for (const m of t.matchAll(/(?<![A-Za-zÀ-ž\d.,])(\d+(?:[.,]\d+)*)(\s*万)?/gu)) {
    let v = parseNumber(m[1], lang);
    if (m[2]) v *= 10000;
    if (Number.isFinite(v)) nums.push(v);
  }
  return nums;
}

export function extractCurrencies(text) {
  return CURRENCIES.filter(c => c.re.test(text)).map(c => c.code);
}

function multisetDiff(a, b) {
  const counts = new Map();
  for (const x of b) counts.set(x, (counts.get(x) || 0) + 1);
  const missing = [];
  for (const x of a) {
    const c = counts.get(x) || 0;
    if (c > 0) counts.set(x, c - 1); else missing.push(x);
  }
  return missing;
}

// 比较源文本与输出。issues: {severity:'error'|'warn', type, detail}
// reference：可被引用但不要求出现的文本（如回复时的来信），其中的数字/货币出现在结果里不算“新增事实”。
export function checkFacts(source, output, { sourceLang = 'zh', targetLang = 'en', ignore = [], reference = '' } = {}) {
  const issues = [];
  const strip = s => ignore.reduce((acc, x) => acc.split(x).join(' '), String(s ?? ''));
  const src = strip(source);
  const out = strip(output);
  const refLang = targetLang === 'zh' ? sourceLang : targetLang;

  for (const code of new Set(extractCodes(src))) {
    if (/^\d/.test(code) && !/\p{L}/u.test(code.replace(/^\d+/, ''))) continue;
    if (!out.includes(code)) issues.push({ severity: 'error', type: 'code_missing', detail: `型号/货号“${code}”未在结果中原样出现` });
  }

  const sNums = extractNumbers(src, sourceLang);
  const oNums = extractNumbers(out, targetLang);
  const uniq = arr => [...new Set(arr)];
  // 数字以单词形式出现也算保留（2 → two/zwei；中文“两个” → 2）。
  const wordsOut = targetLang === 'zh' ? zhNumeralValues(out) : numberWordValues(out, targetLang);
  const wordsSrc = sourceLang === 'zh' ? zhNumeralValues(src) : numberWordValues(src, sourceLang);
  for (const n of uniq(multisetDiff(sNums, oNums))) {
    if (wordsOut.has(n)) continue;
    issues.push({ severity: 'warn', type: 'number_missing', detail: `数字 ${n} 在结果中缺失或被改写，请复核` });
  }
  const refNums = reference ? extractNumbers(reference, refLang) : [];
  for (const n of uniq(multisetDiff(oNums, [...sNums, ...refNums]))) if (!wordsSrc.has(n)) issues.push({ severity: 'warn', type: 'number_added', detail: `结果出现原文没有的数字 ${n}，请确认不是新增事实` });

  const sCur = extractCurrencies(src);
  const oCur = extractCurrencies(out);
  for (const c of sCur) if (!oCur.includes(c)) issues.push({ severity: 'warn', type: 'currency', detail: `原文货币 ${c} 在结果中未出现` });
  const refCur = reference ? extractCurrencies(reference) : [];
  for (const c of oCur) if (!sCur.includes(c) && !refCur.includes(c)) issues.push({ severity: 'warn', type: 'currency_added', detail: `结果出现原文没有的货币 ${c}` });
  return issues;
}
