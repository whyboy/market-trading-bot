import { z } from "zod";

export interface ComponentInstance {
  id: string;
  componentType: string;
  settingsVersion: number;
  settings: unknown;
  children: ComponentInstance[];
}

const MAX_COMPONENTS = 200;
const MAX_COMPONENT_DEPTH = 8;

const instanceSchema: z.ZodType<ComponentInstance> = z.lazy(() =>
  z.object({
    id: z.uuid(),
    componentType: z
      .string()
      .min(1)
      .transform((value) => (value === "premium-gene" ? "limit-up-gene" : value)),
    settingsVersion: z.number().int().positive(),
    settings: z.unknown(),
    children: z.array(instanceSchema),
  }),
);

// Bound recursion before Zod visits an untrusted component tree.
const componentTreeSchema = z.unknown().transform((value, context) => {
  const pending = (Array.isArray(value) ? value : [value]).map((item: unknown) => ({
    item,
    depth: 1,
  }));
  const ids = new Set<string>();
  let count = 0;
  while (pending.length > 0) {
    count += 1;
    const entry = pending.pop();
    if (!entry) break;
    const { item, depth } = entry;
    if (
      count > MAX_COMPONENTS ||
      depth > MAX_COMPONENT_DEPTH ||
      (typeof item === "object" &&
        item !== null &&
        "id" in item &&
        typeof item.id === "string" &&
        ids.has(item.id))
    ) {
      context.addIssue({ code: "custom", message: "组件树超过数量/层级限制或实例 ID 重复。" });
      return z.NEVER;
    }
    if (typeof item !== "object" || item === null) continue;
    if ("id" in item && typeof item.id === "string") ids.add(item.id);
    if ("children" in item && Array.isArray(item.children)) {
      if (item.children.length > MAX_COMPONENTS) {
        context.addIssue({ code: "custom", message: "组件数量超过限制。" });
        return z.NEVER;
      }
      pending.push(...item.children.map((child: unknown) => ({ item: child, depth: depth + 1 })));
    }
  }
  return value;
});

export const componentInstanceSchema = componentTreeSchema.pipe(instanceSchema);
export const componentsSchema = componentTreeSchema.pipe(z.array(instanceSchema));
