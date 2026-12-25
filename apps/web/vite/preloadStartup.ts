import type { HtmlTagDescriptor, Plugin } from "vite-plus";

interface StartupChunk {
  readonly fileName: string;
  readonly facadeModuleId: string | null;
  readonly imports: ReadonlyArray<string>;
  readonly css: ReadonlyArray<string>;
}

/** The files `entry` needs before it can run, in the order a browser should ask for them. */
function startupFiles(
  chunks: ReadonlyArray<StartupChunk>,
  entry: string,
): { readonly scripts: ReadonlyArray<string>; readonly styles: ReadonlyArray<string> } {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const main = chunks.find((chunk) => chunk.facadeModuleId?.split("?")[0]?.endsWith(entry));
  if (main === undefined) throw new Error(`No chunk for ${entry} to preload.`);
  const scripts = new Set<string>();
  const styles = new Set<string>();
  const pending = [main.fileName];
  for (let name = pending.shift(); name !== undefined; name = pending.shift()) {
    const chunk = byName.get(name);
    if (chunk === undefined || scripts.has(name)) continue;
    scripts.add(name);
    for (const style of chunk.css) styles.add(style);
    pending.push(...chunk.imports);
  }
  return { scripts: [...scripts], styles: [...styles] };
}

/**
 * bootstrap.ts imports main.tsx dynamically so a failed download can show an error, which hides
 * the app's chunks from the page until bootstrap has downloaded and run. Naming them in the HTML
 * saves that round trip, most of what a distant server costs a first load.
 */
export function preloadStartupPlugin(): Plugin {
  return {
    name: "t3code:preload-startup",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, { bundle, filename }) {
        if (bundle === undefined || !filename.endsWith("/index.html")) return;
        const chunks = Object.values(bundle).flatMap((output) =>
          output.type === "chunk"
            ? [
                {
                  fileName: output.fileName,
                  facadeModuleId: output.facadeModuleId,
                  imports: output.imports,
                  css: [...(output.viteMetadata?.importedCss ?? [])],
                },
              ]
            : [],
        );
        const { scripts, styles } = startupFiles(chunks, "/src/main.tsx");
        return [
          ...styles.map((file): HtmlTagDescriptor => ({
            tag: "link",
            attrs: { rel: "preload", as: "style", crossorigin: "", href: `/${file}` },
            injectTo: "head",
          })),
          // Vite already names bootstrap's own imports, which main shares.
          ...scripts
            .filter((file) => !html.includes(`"/${file}"`))
            .map((file): HtmlTagDescriptor => ({
              tag: "link",
              attrs: { rel: "modulepreload", crossorigin: "", href: `/${file}` },
              injectTo: "head",
            })),
        ];
      },
    },
  };
}
