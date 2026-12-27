export function HeartIcon({ filled, className }: { filled: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M12 20.5C5.5 16 3 12.6 3 9a4.8 4.8 0 019-2.3A4.8 4.8 0 0121 9c0 3.6-2.5 7-9 11.5z" />
    </svg>
  );
}
