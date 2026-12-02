/** 账户门禁共用现有公共空态和次要按钮样式。 */
export function LoginPrompt({ onLogin }: { onLogin: () => void }) {
  return (
    <div className="component-state" role="status">
      请先登录
      <button type="button" className="button-secondary" onClick={onLogin}>
        登录
      </button>
    </div>
  );
}
