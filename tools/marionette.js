// 最小 Marionette 客户端（Thunderbird/Firefox 远程协议：长度前缀 JSON）。
import net from 'node:net';

export class Marionette {
  constructor(sock) { this.sock = sock; this.buf = ''; this.id = 0; this.pending = new Map(); this.waiters = [];
    sock.setEncoding('utf8');
    sock.on('data', d => { this.buf += d; this.#drain(); }); }
  #drain() {
    for (;;) {
      const i = this.buf.indexOf(':');
      if (i < 0) return;
      const len = Number(this.buf.slice(0, i));
      // 长度按字节计；这里的回复以 ASCII 为主，逐字符近似后再校验 JSON 是否完整
      const rest = this.buf.slice(i + 1);
      const bytes = Buffer.from(rest, 'utf8');
      if (bytes.length < len) return;
      const msg = bytes.subarray(0, len).toString('utf8');
      this.buf = bytes.subarray(len).toString('utf8');
      const data = JSON.parse(msg);
      if (Array.isArray(data)) {
        const [, id, err, result] = data;
        const p = this.pending.get(id);
        this.pending.delete(id);
        if (p) (err ? p.reject(new Error(`${err.error}: ${err.message}`)) : p.resolve(result));
      } else this.waiters.shift()?.(data);
    }
  }
  hello() { return new Promise(r => this.waiters.push(r)); }
  send(cmd, params = {}) {
    const id = ++this.id;
    const s = JSON.stringify([0, id, cmd, params]);
    this.sock.write(`${Buffer.byteLength(s)}:${s}`);
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

export async function connect(MARIONETTE_PORT = 2829) {
  const deadline = Date.now() + 60000;
  for (;;) {
    try {
      const sock = await new Promise((res, rej) => { const s = net.connect(MARIONETTE_PORT, '127.0.0.1', () => res(s)); s.on('error', rej); });
      const m = new Marionette(sock);
      await m.hello();
      return m;
    } catch (e) {
      if (Date.now() > deadline) throw new Error(`无法连接 Marionette：${e.message}`);
      await new Promise(r => setTimeout(r, 1000));
    }
  }
}

export const exec = (m, script, args = []) => m.send('WebDriver:ExecuteScript', { script, args, sandbox: 'system' }).then(r => r.value);
