const SOURCE_SELECTOR = "pre > code.language-mermaid";

let renderCount = 0;
let queue: Promise<void> = Promise.resolve();

async function renderDiagrams(): Promise<void> {
  // Swap each code block for a container that keeps the source for re-rendering.
  for (const code of document.querySelectorAll(SOURCE_SELECTOR)) {
    const container = document.createElement("div");
    container.className = "mermaid-diagram my-6 flex justify-center";
    container.dataset.source = code.textContent ?? "";
    code.parentElement?.replaceWith(container);
  }

  const containers = document.querySelectorAll<HTMLElement>(".mermaid-diagram");
  if (containers.length === 0) return;

  // Loaded on demand, so pages without diagrams don't download the library.
  const { default: mermaid } = await import("mermaid");
  const theme = document.documentElement.getAttribute("data-theme");
  mermaid.initialize({
    startOnLoad: false,
    theme: theme === "dark" ? "dark" : "default",
  });

  for (const container of containers) {
    const source = container.dataset.source ?? "";
    const id = `mermaid-svg-${renderCount++}`;
    try {
      const { svg } = await mermaid.render(id, source);
      container.innerHTML = svg;
    } catch {
      // Show the source when the diagram has a syntax error.
      document.getElementById(`d${id}`)?.remove();
      const pre = document.createElement("pre");
      pre.textContent = source;
      container.replaceChildren(pre);
    }
  }
}

// Serialised because mermaid keeps global state while rendering.
function schedule(): void {
  // A failed library download must not block later attempts.
  queue = queue.then(renderDiagrams).catch(() => {});
}

document.addEventListener("astro:page-load", schedule);

new MutationObserver(schedule).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-theme"],
});
