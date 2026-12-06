# JANUS Windows 差量更新

这个包为**已经安装**的 JANUS 更新经人工选定的工作台、文本聊天、只读复核工具及说明，不包含 Electron、模型、源项目、完整旧模块或用户配置。它不是首装包。在线版本仅支持构建清单中经过实物核验的 Windows 安装；文件正在使用、位置是联接、内容不符或缺少范围内的文件时拒绝覆盖。

## 使用

- 已有用户使用原应用的更新入口。程序先校验版本和 SHA-256，再将自己的 PID 与安装目录交给本更新器。只有 PID 确实属于选定程序、自然退出、写入后各文件都通过哈希检查时，才自动重新打开同位置的 JANUS，不恢复或注入任何任务指令。若启动更新器时原进程已经退出、因而无法核实它的身份，更新后请手动打开应用。
- 手动使用：双击，选择**包含** `JANUS.exe` 的目录，而非用户资料目录或 `resources/app`。也可以先用 `--dir "<程序目录>" --verify` 只读校验，再以 `--apply` 更新，或 `--rollback` 还原。手动模式不启动或强制结束应用。
- 安装确认文件原始 SHA-256 后才重建差异；只在 `resources/app` 范围内写入；原有 `package.json` 仅换版本数字。只读探针是手动功能，安装时不会请求模型或读取凭据。内置 UI 对比的主程序文件也只替换既有版本常量，不整体更换。
- 还原需要**同一更新包**及其留下的隐藏事务目录 `.janus-ui-update-…`。遇到后来被手改的目标文件不覆盖；其他改动必须先自行另存。正常还原会删除该次创建的文件、空目录和已验证备份；发现额外文件则保留事务目录并报告。要使用原版卸载器完全清除程序，先还原本次更新。
- SHA-256 用于验证是否与可信发布清单一致，**不等同于数字签名**。成功验证的是本地文件变化，不是线上模型、远程目标或所有 JANUS 功能验证。

## 维护

只使用本机 Python 3.8+、Git 和 Windows .NET Framework 自带的 x64 `csc.exe`，构建本身不访问网络。把可信原版安装器提取到独立临时目录，不执行里面的程序。将每版**只包含本轮变更**的文件树准备好，再编写 UTF-8 `variants.json`：

    [{
      "baseVersion": "2.6.66",
      "baseRef": "<40 位 Git 提交>",
      "baseRoot": "C:/build/official-2.6.66/resources/app",
      "sourceRoot": "C:/build/2.6.66-review/after",
      "files": ["desktop/renderer/src/home-brief.js", "desktop/renderer/src/main.js"]
    }]

`baseRoot` 需含原件，`sourceRoot` 的新文件和修改后的文件必须逐项审核。程序只接受固定白名单中的路径。公开源码与经独立核验的安装原件不一致时，可在该变体给出 `baseOverrides: { "相对路径": "已核实的原件 SHA-256" }`；否则不放行。不要从未经核验的装机环境反向生成信任值。自动多基线模式要求 `package.json` 与 `desktop/main/main.js` 的版本值一致，如提供 `src/main.js` 也只改其版本常量，不从调整后的源码拷贝整个主入口。生成物是带变化文件哈希清单的 PE 与同名 JSON 收据；不要把差量包宣传为所有旧版本通用的全量安装包。

    python scripts/ui-update/build.py --repo . --variants C:/build/variants.json --label 2.6.68 --out C:/build/out/JANUS-Setup-Update.exe
    pwsh -NoProfile -File scripts/ui-update/test-package.ps1
    pwsh -NoProfile -File scripts/ui-update/test-online.ps1

两份离线测试在独立临时目录生成合成应用，不会更新或停止实际 JANUS。发布还须验证**要上传的最终字节**在各真实基线副本的旧更新器中可被识别、完成下载和哈希/版本检查、应用及还原；合成夹具不能证明 GitHub 已发布或某台生产机器已升级。
