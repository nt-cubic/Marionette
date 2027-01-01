/** Two page boundaries, with the same card types at the start of each.
 * A position-based disclosure would accidentally open on the older page. */
export function pagedHistory(sessionId, imagePath, turns = 450) {
  const events = [];
  for (let n = 1; n <= turns; n++) {
    const at = (step) => new Date(Date.UTC(2026, 10, 12, 8, n, step)).toISOString();
    const rich = n === 251;
    const text = rich ? "检查导出的明细和预览图。" : "核对导出记录 " + n + "。";
    events.push({ type:"user_message", text, sessionId, messageId:"q-"+n, createdAt:at(0), sentAt:at(0) });
    for (const step of [1,2]) {
      const file = "src/report-" + n + "-" + step + ".ts";
      events.push({ type:"tool_call", sessionId, text:"Read " + file, toolName:"read",
        title:"Read " + file, toolCallId:"t-"+n+"-"+step, path:file, status:"completed",
        createdAt:at(step), completedAt:at(step + 1) });
    }
    const reply = rich ? [
      "按日期顺序列出了全部记录。", "![导出预览](" + imagePath + ")",
      "```ts\n" + Array.from({length:32}, (_,i)=>"export const row" + (i+1) + " = " + (i+1) + ";").join("\n") + "\n```",
      "最后一行也在。"
    ].join("\n\n") : "第 " + n + " 份记录已核对。" + "各项内容一致。".repeat(n % 9);
    events.push({ type:"assistant_message", text:reply, sessionId, messageId:"a-"+n,
      createdAt:at(5), endedAt:at(9), durationMs:4000 });
  }
  return events;
}
