import { useEffect, useState } from 'react';

/** Whether this browser tab is in front and focused, so what it shows is being seen. */
export const usePageLooking = (): boolean => {
  const read = () => typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus();
  const [looking, setLooking] = useState(read);
  useEffect(() => {
    const update = () => setLooking(read());
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
    };
  }, []);
  return looking;
};

const DOT_COLOR = '#ef4444';

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });

/**
 * Puts a red dot on the browser tab's favicon while `on`, and puts the icon
 * back exactly as it was found when it goes off. The sheet disguise swaps the
 * favicon too, so callers keep this off while it is up.
 */
export const useUnreadFavicon = (on: boolean): void => {
  useEffect(() => {
    if (!on) return;
    const icon = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
    if (!icon) return;
    const previousHref = icon.getAttribute('href');
    const previousType = icon.getAttribute('type');
    let cancelled = false;

    const drawDot = (ctx: CanvasRenderingContext2D, size: number) => {
      const r = size * 0.22;
      const x = size - r - 1;
      const y = r + 1;
      ctx.beginPath();
      ctx.arc(x, y, r + size * 0.05, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = DOT_COLOR;
      ctx.fill();
    };

    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const apply = () => {
      if (cancelled) return;
      icon.setAttribute('type', 'image/png');
      icon.setAttribute('href', canvas.toDataURL('image/png'));
    };

    loadImage(icon.href)
      .then((image) => {
        ctx.drawImage(image, 0, 0, size, size);
        drawDot(ctx, size);
        apply();
      })
      .catch(() => {
        // No readable icon: a dot on its own still says "something new".
        drawDot(ctx, size);
        apply();
      });

    return () => {
      cancelled = true;
      if (previousHref === null) icon.removeAttribute('href');
      else icon.setAttribute('href', previousHref);
      if (previousType === null) icon.removeAttribute('type');
      else icon.setAttribute('type', previousType);
    };
  }, [on]);
};
