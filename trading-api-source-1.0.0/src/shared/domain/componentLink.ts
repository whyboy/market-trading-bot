export interface ComponentLinkCapabilities {
  active?: string;
  passive?: string;
}

export interface ComponentLinkSettings {
  activeLinkGroup?: number;
  passiveLinkGroup?: number;
}

export function isComponentLinkGroup(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 8;
}

/** 缺省使用第 1 组，显式的 0 只关闭对应方向。 */
export function readComponentLink(value: unknown) {
  const source = value && typeof value === "object" ? value : {};
  return {
    activeLinkGroup:
      "activeLinkGroup" in source && isComponentLinkGroup(source.activeLinkGroup)
        ? source.activeLinkGroup
        : 1,
    passiveLinkGroup:
      "passiveLinkGroup" in source && isComponentLinkGroup(source.passiveLinkGroup)
        ? source.passiveLinkGroup
        : 1,
  };
}

/** 归一化业务配置时保留已保存的方向字段。 */
export function normalizeComponentLink(value: unknown): ComponentLinkSettings {
  const source = value && typeof value === "object" ? value : {};
  const groups = readComponentLink(source);
  return {
    ...("activeLinkGroup" in source ? { activeLinkGroup: groups.activeLinkGroup } : {}),
    ...("passiveLinkGroup" in source ? { passiveLinkGroup: groups.passiveLinkGroup } : {}),
  };
}
