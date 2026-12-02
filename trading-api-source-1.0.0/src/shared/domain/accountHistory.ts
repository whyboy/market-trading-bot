/** 最近使用的账号在前；各来源在自己的加密账户记录中保存。 */
export function accountHistory(history: readonly string[] | undefined, account: string): string[] {
  return [...new Set([account, ...(history ?? [])])]
    .filter((value) => /^\d{4,32}$/.test(value))
    .slice(0, 12);
}
