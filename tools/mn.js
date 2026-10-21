// 调试用：连接到已运行（-marionette）的 Thunderbird，执行 chrome 脚本或截图。
// 用法：tools/node.sh tools/mn.js eval "<script>"   |   tools/node.sh tools/mn.js shot out.png
import { writeFileSync } from 'node:fs';
import { connect, exec } from './marionette.js';
const [cmd, arg] = process.argv.slice(2);
const m = await connect(Number(process.env.E2E_MARIONETTE_PORT || 2829));
await m.send('WebDriver:NewSession', { capabilities: {} }).catch(() => {});
await m.send('Marionette:SetContext', { value: 'chrome' });
if (cmd === 'eval') console.log(JSON.stringify(await exec(m, arg), null, 1));
if (cmd === 'shot') {
  const handles = await m.send('WebDriver:GetWindowHandles');
  let i = 0;
  for (const h of handles) {
    await m.send('WebDriver:SwitchToWindow', { handle: h });
    const r = await m.send('WebDriver:TakeScreenshot', { full: false });
    writeFileSync(arg.replace('.png', `-${i++}.png`), Buffer.from(r.value, 'base64'));
  }
  console.log('shots:', i);
}
process.exit(0);
