// sessionDae/cli/src/ui/input.mjs
//
// PTY/终端原始输入解析：把 stdin 字节流转成语义事件（text / submit / 方向键 /
// 退格 / Ctrl 组合键 / ESC / Shift+Tab / 括号粘贴）。服务端 pty-submit 的
// legacy 路径会发送 bracketed paste + 延迟 Enter；dialog-response 会发送数字、
// 方向键 CSI、Enter、ESC 或 Ctrl-C —— 都在这里统一解析。

export function CreateInputParser_() {
  let paste = false;
  let paste_buf = "";

  /** @returns {Array<{type:string,text?:string}>} */
  function Feed(chunk) {
    const events = [];
    let s = String(chunk ?? "");
    s = s.replace(/\r\n/g, "\r");
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      const code = ch.charCodeAt(0);

      if (paste) {
        // 括号粘贴模式：收集完整内容，直到 ESC[201~；其中的回车不触发提交。
        paste_buf += s.slice(i);
        const end_idx = paste_buf.indexOf("\x1b[201~");
        if (end_idx < 0) {
          i = s.length;
          break;
        }
        const content = paste_buf.slice(0, end_idx);
        if (content) events.push({ type: "text", text: content.replace(/\r/g, "\n") });
        const rest = paste_buf.slice(end_idx + 6);
        paste_buf = "";
        paste = false;
        i = s.length;
        if (rest) {
          const more = Feed(rest);
          for (const ev of more) events.push(ev);
        }
        break;
      }

      if (ch === "\x1b") {
        const next = s[i + 1];
        if (next === "[") {
          // CSI: ESC [ params final
          let j = i + 2;
          while (j < s.length && !/[@-~]/.test(s[j])) j++;
          if (j >= s.length) {
            // 不完整 CSI（序列被切断）：忽略剩余，等待下一块。
            i = s.length;
            break;
          }
          const params = s.slice(i + 2, j);
          const final = s[j];
          i = j + 1;
          if (params === "200" && final === "~") {
            paste = true;
            paste_buf = "";
            continue;
          }
          if (params === "201" && final === "~") {
            paste = false;
            continue;
          }
          if (final === "A") events.push({ type: "up" });
          else if (final === "B") events.push({ type: "down" });
          else if (final === "C") events.push({ type: "right" });
          else if (final === "D") events.push({ type: "left" });
          else if (final === "H" || (final === "~" && (params === "1" || params === "7"))) events.push({ type: "home" });
          else if (final === "F" || (final === "~" && (params === "4" || params === "8"))) events.push({ type: "end" });
          else if (final === "Z") events.push({ type: "shift-tab" });
          else if (final === "~") {
            const num = Number.parseInt(params.split(";")[0], 10);
            if (num === 3) events.push({ type: "delete" });
            else if (num === 1 || num === 7) events.push({ type: "home" });
            else if (num === 4 || num === 8) events.push({ type: "end" });
          }
          continue;
        }
        if (next === "O") {
          // SS3 应用光标键
          const final = s[i + 2];
          i += 3;
          if (final === "A") events.push({ type: "up" });
          else if (final === "B") events.push({ type: "down" });
          else if (final === "C") events.push({ type: "right" });
          else if (final === "D") events.push({ type: "left" });
          else if (final === "H") events.push({ type: "home" });
          else if (final === "F") events.push({ type: "end" });
          continue;
        }
        // 单独 ESC（服务端 dialog abort 会发送裸 \x1b）
        events.push({ type: "escape" });
        i += 1;
        continue;
      }

      if (ch === "\x03") { events.push({ type: "ctrl-c" }); i++; continue; }
      if (ch === "\x04") { events.push({ type: "ctrl-d" }); i++; continue; }
      if (ch === "\x15") { events.push({ type: "ctrl-u" }); i++; continue; }
      if (ch === "\x0b") { events.push({ type: "ctrl-k" }); i++; continue; }
      if (ch === "\x17") { events.push({ type: "ctrl-w" }); i++; continue; }
      if (ch === "\x0c") { events.push({ type: "ctrl-l" }); i++; continue; }
      if (ch === "\x01") { events.push({ type: "home" }); i++; continue; }
      if (ch === "\x05") { events.push({ type: "end" }); i++; continue; }
      if (ch === "\t") { events.push({ type: "tab" }); i++; continue; }
      if (ch === "\x7f" || ch === "\b") { events.push({ type: "backspace" }); i++; continue; }
      if (ch === "\r" || ch === "\n") { events.push({ type: "submit" }); i++; continue; }
      if (code < 32) { i++; continue; }

      // 普通文本：合并连续可打印字符直到下一个控制字符
      let j = i;
      while (j < s.length) {
        const c = s[j];
        const cc = c.charCodeAt(0);
        if (c === "\x1b" || c === "\x03" || c === "\x04" || c === "\x15" || c === "\x0b" || c === "\x17" || c === "\x0c" || c === "\x01" || c === "\x05" || c === "\t" || c === "\x7f" || c === "\b" || c === "\r" || c === "\n" || cc < 32) break;
        j++;
      }
      if (j > i) {
        events.push({ type: "text", text: s.slice(i, j) });
        i = j;
      } else {
        i++;
      }
    }
    return events;
  }

  return { Feed, IsPaste: () => paste };
}
