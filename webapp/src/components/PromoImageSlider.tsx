"use client";

import { useRef, useState } from "react";

// 販促品の画像（1〜5枚）。スタッフの商品詳細と、会社の商品詳細で使う
export function PromoImageSlider({ images }: { images: string[] }) {
  const [imageIndex, setImageIndex] = useState(0);
  // 画像は指で横にスライドして見られる（スクロールスナップ）。矢印・点を押した時はそこまでスクロールする
  const sliderRef = useRef<HTMLDivElement>(null);
  function showImage(i: number) {
    const el = sliderRef.current;
    const next = (i + images.length) % images.length;
    if (el) el.scrollTo({ left: next * el.clientWidth, behavior: "smooth" });
    setImageIndex(next);
  }

  if (images.length === 0) return null;
  return (
    <div className="relative mb-3">
      <div className="relative aspect-square w-full overflow-hidden rounded-lg bg-background">
        <div
          ref={sliderRef}
          data-testid="promo-image-slider"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.clientWidth > 0) setImageIndex(Math.round(el.scrollLeft / el.clientWidth));
          }}
          className="flex h-full w-full snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {images.map((url) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={url} src={url} alt="" draggable={false} className="h-full w-full shrink-0 snap-center object-cover" />
          ))}
        </div>
        {images.length > 1 ? (
          <>
            <button
              type="button"
              aria-label="前の画像"
              onClick={() => showImage(imageIndex - 1)}
              className="absolute left-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-sm text-white"
            >
              ＜
            </button>
            <button
              type="button"
              aria-label="次の画像"
              onClick={() => showImage(imageIndex + 1)}
              className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-sm text-white"
            >
              ＞
            </button>
          </>
        ) : null}
      </div>
      {images.length > 1 ? (
        <div className="mt-1.5 flex justify-center gap-1.5">
          {images.map((url, i) => (
            <button
              key={url}
              type="button"
              aria-label={`${i + 1}枚目の画像を表示`}
              onClick={() => showImage(i)}
              aria-current={i === imageIndex ? "true" : undefined}
              className={`h-1.5 w-1.5 rounded-full ${i === imageIndex ? "bg-primary" : "bg-border"}`}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
