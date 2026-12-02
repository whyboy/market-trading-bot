import type { BrokerStatus } from "@shared/contracts/broker";

/** 券商取前两个字，客户取第一个字。 */
export function accountHeaderLabel(account?: Pick<BrokerStatus, "clientName" | "companyName">) {
  const company = Array.from(account?.companyName?.trim() ?? "")
    .slice(0, 2)
    .join("");
  const client = Array.from(account?.clientName?.trim() ?? "")[0];
  if (!company && !client) return "-";
  return `${company || "-"} ${client || "-"}`;
}
