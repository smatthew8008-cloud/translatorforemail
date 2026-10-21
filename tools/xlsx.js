// 最小 XLSX 读取器（仅读取第一个工作表的单元格文本），无外部依赖。
// 限制解压总大小，防止压缩炸弹；不解析外部实体（只用正则读取 XML 文本）。

import { inflateRawSync } from 'node:zlib';

const MAX_UNCOMPRESSED = 300 * 1024 * 1024;

export function unzip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('不是 ZIP/XLSX 文件');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP 中央目录损坏');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + elen + clen;
    total += usize;
    if (total > MAX_UNCOMPRESSED) throw new Error('解压后体积超过限制');
    const lnlen = buf.readUInt16LE(off + 26), lelen = buf.readUInt16LE(off + 28);
    const data = buf.subarray(off + 30 + lnlen + lelen, off + 30 + lnlen + lelen + csize);
    files.set(name, () => (method === 8 ? inflateRawSync(data, { maxOutputLength: usize + 1024 }) : data));
  }
  return files;
}

const decode = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');

function colIndex(ref) {
  const letters = ref.match(/^[A-Z]+/)[0];
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function readSheet(buf, sheet = 'xl/worksheets/sheet1.xml') {
  const files = unzip(buf);
  const shared = [];
  if (files.has('xl/sharedStrings.xml')) {
    const xml = files.get('xl/sharedStrings.xml')().toString('utf8');
    for (const si of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push(decode([...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join('')));
    }
  }
  if (!files.has(sheet)) throw new Error(`工作表不存在：${sheet}`);
  const xml = files.get(sheet)().toString('utf8');
  const rows = [];
  for (const row of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const c of row[1].matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const [, ref, attrs, inner = ''] = c;
      const type = attrs.match(/t="(\w+)"/)?.[1];
      let v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '';
      if (type === 's') v = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') v = decode([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join(''));
      else v = decode(v);
      cells[colIndex(ref)] = v;
    }
    rows.push(Array.from(cells, x => x ?? ''));
  }
  return rows;
}
