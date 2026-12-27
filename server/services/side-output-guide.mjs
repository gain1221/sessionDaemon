// Shared by the browser composer and the server enqueue path. Keep browser-safe.
export function SideOutputGuide(id) {
  return `脚本生成 PDF 等文件时，在同一条 Bash 命令中明确使用工作区目录 .sessionDae-outputs/${id}/ 并在此保存文件。`;
}
