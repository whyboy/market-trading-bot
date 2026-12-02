/** 操作等待与账户连接阶段分开；只保存操作名，不保存凭据。 */
export const accountOperationLabels = {
  login: "正在登录…",
  logout: "正在退出登录…",
  preferences: "正在保存设置…",
  // 空文案表示此操作静默等待，成功后只通过倒计时反馈。
  sendSms: "",
  captcha: "正在读取图形验证码…",
  restore: "正在恢复会话…",
  reconnect: "正在连接行情…",
  verifyChallenge: "正在验证…",
  refreshChallenge: "正在刷新图形验证…",
  status: "正在读取账户状态…",
  revealPassword: "正在读取已保存密码…",
} as const;
export type AccountOperation = keyof typeof accountOperationLabels;
