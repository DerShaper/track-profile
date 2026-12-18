/** A modal loading bar for long operations (opening projects, loading scans, saving). */

export interface Progress {
  /** Show a step. `fraction` between 0 and 1, or null for an indeterminate bar. */
  step(label: string, fraction?: number | null): Promise<void>;
  close(): void;
}

let current: HTMLDivElement | null = null;

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

export function showProgress(title: string): Progress {
  current?.remove();
  const backdrop = document.createElement('div');
  backdrop.className = 'progress-backdrop';
  backdrop.innerHTML = `<div class="progress-box" role="progressbar" aria-valuemin="0" aria-valuemax="100">
    <div class="progress-title"></div>
    <div class="progress-track"><div class="progress-bar"></div></div>
    <div class="progress-label"></div>
  </div>`;
  backdrop.querySelector('.progress-title')!.textContent = title;
  document.body.appendChild(backdrop);
  current = backdrop;
  const box = backdrop.querySelector<HTMLDivElement>('.progress-box')!;
  const bar = backdrop.querySelector<HTMLDivElement>('.progress-bar')!;
  const label = backdrop.querySelector<HTMLDivElement>('.progress-label')!;
  let lastPaint = 0;
  return {
    async step(text, fraction = null) {
      const indeterminate = fraction === null || fraction === undefined;
      box.classList.toggle('indeterminate', indeterminate);
      const percent = indeterminate ? null : Math.round(Math.max(0, Math.min(1, fraction)) * 100);
      bar.style.width = percent === null ? '' : `${percent}%`;
      label.textContent = percent === null ? text : `${text} · ${percent} %`;
      if (percent === null) box.removeAttribute('aria-valuenow'); else box.setAttribute('aria-valuenow', String(percent));
      // Let the browser paint, but not on every tiny update.
      const now = performance.now();
      if (indeterminate || now - lastPaint > 50) { lastPaint = now; await frame(); }
    },
    close() {
      backdrop.remove();
      if (current === backdrop) current = null;
    },
  };
}
