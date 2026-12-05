/** Joins class names, dropping anything falsy. */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

type VariantMap = Record<string, Record<string, string>>;

/**
 * A component's classes as a function of its variants:
 *
 *   const button = variants({ base: "…", variants: { size: { sm: "…", md: "…" } }, defaults: { size: "md" } });
 *   button({ size: "sm" }, "extra");
 */
export function variants<V extends VariantMap>(config: {
  base: string;
  variants: V;
  defaults: { [K in keyof V]: keyof V[K] };
}) {
  return (
    chosen: { [K in keyof V]?: keyof V[K] | null } = {},
    extra?: string | false | null,
  ): string => {
    const parts = [config.base];
    for (const name of Object.keys(config.variants) as Array<keyof V>) {
      const value = chosen[name] ?? config.defaults[name];
      const classes = config.variants[name]?.[value as string];
      if (classes) parts.push(classes);
    }
    return cn(...parts, extra);
  };
}
