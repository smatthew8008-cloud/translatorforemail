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

// 统一紧贴金额的币种写法，避免 USD100 被识别为货号。
function separateCurrency(text) {
  return String(text).replace(/\b(USD|EUR|CNY|RMB|GBP|CHF)(?=\d)/g, '$1 ')
    .replace(/(\d)(USD|EUR|CNY|RMB|GBP|CHF)\b/g, '$1 $2');
}

export function extractCodes(text) {
  const out = [];
  for (const m of separateCurrency(text).matchAll(CODE_RE)) {
    const s = m[0];
    if (/[㐀-鿿]/.test(s)) continue;           // 中文与数字混排（如“3个”）不是型号
    if (/^\d+(st|nd|rd|th|x|pcs?|sets?|Stk)$/i.test(s)) continue;
    if (/^\d+(?:\.\d+)?(mm|cm|ml|mg|kg|g|m|l|h)$/i.test(s)) continue;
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
  let t = separateCurrency(text);
  // 德文日期中的点不是千位分隔符。
  if (lang === 'de') t = t.replace(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/g, '$1 $2 $3');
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
  const normalized = separateCurrency(text);
  return CURRENCIES.filter(c => c.re.test(normalized)).map(c => c.code);
}

// 比较数值和单位的组合，捕获数字未变但单位或对应关系改变的情况。
const UNIT_NAMES = { 毫米: 'mm', 厘米: 'cm', 毫升: 'ml', 千克: 'kg', 公斤: 'kg', 克: 'g', 毫克: 'mg', 米: 'm', 升: 'l', '％': '%' };
function measurements(text, lang) {
  const values = [];
  for (const m of text.matchAll(/(?<![A-Za-z\d.,])(\d+(?:[.,]\d+)*)[ \t]*(毫米|厘米|毫升|千克|公斤|毫克|克|米|升|[%％]|(?:mm|cm|ml|mg|kg|g|m|l)(?![a-z\d]))/gi)) {
    const n = parseNumber(m[1], lang);
    if (Number.isFinite(n)) values.push(n + ' ' + (UNIT_NAMES[m[2]] || m[2].toLowerCase()));
  }
  return values;
}

// 只比较顺序明确的完整日期，避免猜测 03/04 等短日期。
function dates(text, lang) {
  const result = [];
  for (const m of text.matchAll(/(?<!\d)(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?(?!\d)/g)) {
    result.push([m[1], +m[2], +m[3]].join('-'));
  }
  if (lang === 'de') {
    for (const m of text.matchAll(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/g)) result.push([m[3], +m[2], +m[1]].join('-'));
  }
  if (lang === 'en') {
    for (const m of text.matchAll(/\b([A-Z][a-z]+) (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})\b/g)) {
      const month = MONTHS[m[1].toLowerCase()];
      if (month) result.push([m[3], month, +m[2]].join('-'));
    }
  }
  return result;
}

function prices(text, lang) {
  const prices = [];
  const currency = '(?:USD|EUR|CNY|RMB|GBP|CHF|美元|欧元|人民币|英镑|瑞士法郎|元|[$€£¥￥])';
  const amount = '(?<![a-z\\d.,])(\\d+(?:[.,]\\d+)*)';
  const pattern = new RegExp(currency + '[ \\t]*' + amount + '|' + amount + '[ \\t]*' + currency, 'gi');
  for (const match of separateCurrency(text).matchAll(pattern)) {
    const n = parseNumber(match[1] ?? match[2], lang);
    const [code] = extractCurrencies(match[0]);
    if (code && Number.isFinite(n)) prices.push(code + ' ' + n);
  }
  return prices;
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

  const sourceCodes = new Set(extractCodes(src));
  const outputCodes = new Set(extractCodes(out));
  const referenceCodes = new Set(extractCodes(strip(reference)));
  for (const code of sourceCodes) {
    if (!outputCodes.has(code)) issues.push({ severity: 'error', type: 'code_missing', detail: `型号/货号“${code}”未在结果中原样出现` });
  }
  for (const code of outputCodes) {
    if (!sourceCodes.has(code) && !referenceCodes.has(code)) issues.push({ severity: 'warn', type: 'code_added', detail: '结果中出现新型号或货号“' + code + '”，请核对' });
  }
  const missingMeasures = multisetDiff(measurements(src, sourceLang), measurements(out, targetLang));
  for (const value of new Set(missingMeasures)) {
    issues.push({ severity: 'warn', type: 'measurement', detail: '请核对原文中的数值和单位 ' + value });
  }

  const sNums = extractNumbers(src, sourceLang);
  const oNums = extractNumbers(out, targetLang);
  const sourceDates = dates(src, sourceLang);
  const outputDates = dates(out, targetLang);
  if (sourceDates.length === outputDates.length) {
    for (const date of new Set(multisetDiff(sourceDates, outputDates))) {
      issues.push({ severity: 'warn', type: 'date', detail: '请核对原文日期 ' + date + ' 的年月日' });
    }
  }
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
  const outputPrices = prices(out, targetLang);
  for (const price of new Set(multisetDiff(prices(src, sourceLang), outputPrices))) {
    if (outputPrices.length) issues.push({ severity: 'warn', type: 'price', detail: '请核对原文中的金额和币种 ' + price });
  }
  for (const c of sCur) if (!oCur.includes(c)) issues.push({ severity: 'warn', type: 'currency', detail: `原文货币 ${c} 在结果中未出现` });
  const refCur = reference ? extractCurrencies(reference) : [];
  for (const c of oCur) if (!sCur.includes(c) && !refCur.includes(c)) issues.push({ severity: 'warn', type: 'currency_added', detail: `结果出现原文没有的货币 ${c}` });
  return issues;
}
