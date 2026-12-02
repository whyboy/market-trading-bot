import { AccountPasswordInput } from "../../../shared/components/account";

export function PasswordField({
  phone,
  saved,
  savedLength,
  password,
  onChange,
  reveal,
  label = "密码",
  placeholder,
  id = "account-password",
}: {
  phone: string;
  saved: boolean;
  savedLength?: number;
  password: string;
  onChange: (value: string) => void;
  reveal: (phone: string) => Promise<string>;
  label?: string;
  placeholder?: string;
  id?: string;
}) {
  return (
    <AccountPasswordInput
      id={id}
      label={label}
      placeholder={placeholder ?? `请输入${label}`}
      password={password}
      saved={saved}
      savedLength={savedLength}
      onChange={onChange}
      onReveal={() => reveal(phone)}
    />
  );
}
