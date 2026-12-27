// sessionDae/server/services/file-tools.mjs
//
// 工作区文件工具：路径安全校验、目录浏览与文件读写，供 PTY 工具钩子与工作区文件接口复用。

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const python = fileURLToPath(new URL("../../file-tools/venv/bin/python3", import.meta.url));

// Keep the project interpreter, PATH and project dependencies untouched.
export function AttachFileTools(args,env,id,interpreter=python) {
  if (!existsSync(interpreter) || !/^[a-zA-Z0-9_-]+$/.test(id)) return;
  env.SESSIONDAE_FILE_PYTHON = interpreter;
  const guide = [
    "仅在用户要求生成文件且当前权限允许时使用以下工具。遵守已有审批和 btw 规则。",
    '用 Bash 执行 "$SESSIONDAE_FILE_PYTHON" -I - ，通过 heredoc 输入 Python 脚本。该独立环境已安装 docx、openpyxl、pptx、reportlab、PIL 和 imageio_ffmpeg。无需自行安装。',
    "Word 用 docx.Document，Excel 用 openpyxl.Workbook，PPT 用 pptx.Presentation，中文 PDF 可用 reportlab 的 UnicodeCIDFont('STSong-Light')，图片用 PIL.Image。不要只给示例代码或更改扩展名。",
    "遵循用户指定的保存位置。未指定时，在同一条 Bash 命令中创建并明确写入工作区的 .sessionDae-outputs/"+id+"/ 目录，文件直接放在该目录下。若用户要求项目根目录，请直接在 save 等调用中写明文件名。",
    "避免覆盖同名文件。完成后实际打开验证格式与内容，成功才给出真实路径，失败时说明原因。"
  ].join("\n");
  const i=args.indexOf("--append-system-prompt");
  if(i<0) args.push("--append-system-prompt",guide);
  else args[i+1]+="\n"+guide;
}
