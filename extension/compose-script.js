// 撰写窗口编辑器内运行的脚本：读取选区、在光标/选区/开头插入内容。
// 使用 execCommand 插入，Thunderbird 原生撤销（Ctrl+Z）可直接撤回；签名、引用、附件、内联图片不被触碰。

(() => {
  if (window.__tbaiComposeScript) return;
  window.__tbaiComposeScript = true;

  function selectionInfo() {
    const sel = window.getSelection();
    const text = sel ? sel.toString() : '';
    return { hasSelection: !!text, text, isEditable: document.body?.isContentEditable ?? false };
  }

  function placeCaretAtStart() {
    const sel = window.getSelection();
    const range = document.createRange();
    range.setStart(document.body, 0);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function insert({ mode, text, html, expectedSelection, plain }) {
    const sel = window.getSelection();
    if (mode === 'replaceSelection') {
      const current = sel ? sel.toString() : '';
      if (!current) return { ok: false, reason: 'no_selection' };
      if (expectedSelection != null && current !== expectedSelection) return { ok: false, reason: 'selection_changed' };
    } else if (mode === 'top') {
      placeCaretAtStart();
    } else if (mode !== 'cursor') {
      return { ok: false, reason: 'bad_mode' };
    }
    document.body.focus();
    const ok = plain || !html
      ? document.execCommand('insertText', false, text)
      : document.execCommand('insertHTML', false, html);
    return { ok, reason: ok ? '' : 'exec_failed' };
  }

  messenger.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'tbai:ping') return Promise.resolve({ ok: true });
    if (msg?.type === 'tbai:getSelection') return Promise.resolve(selectionInfo());
    if (msg?.type === 'tbai:insert') return Promise.resolve(insert(msg));
    return undefined;
  });
})();
