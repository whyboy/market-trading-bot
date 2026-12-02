// Windows archives lose the Unix executable modes of Electron and its helpers.
if (process.platform === "win32") {
  console.error("请在 Linux 或 WSL2 的 Linux 文件系统中运行 pnpm package:linux，以保留执行权限和符号链接。");
  process.exitCode = 1;
}
