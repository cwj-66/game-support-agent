/** A gamepad in a speech bubble. */
export default function BrandMark({ size = 30 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" focusable="false" className="brand-mark">
      <path fill="#2f4bcc" d="M12.5 7h15C34 7 38 10 38 16v7c0 5.3-4.1 9-10.3 9h-8.6l-9.4 5.1c-.8.4-1.6-.2-1.5-1.1l.7-5.4C4.2 29.1 2 25.7 2 21.4V17C2 10.8 6 7 12.5 7Z"/>
      <path fill="#4565ed" d="M12.2 4.5h15.6C34.4 4.5 38 8.3 38 14v5.1c0 5.6-3.5 9.1-10.2 9.1H18l-9.7 6.9 1-7.5C4.6 26.1 2 22.7 2 18v-3.6c0-6 4.1-9.9 10.2-9.9Z"/>
      <path d="M9 16.4h8.3M13.15 12.25v8.3" fill="none" stroke="white" strokeWidth="2.9" strokeLinecap="round"/>
      <circle cx="25.4" cy="18.8" r="2.05" fill="#fff"/><circle cx="30" cy="14.1" r="2.05" fill="#fff"/>
    </svg>
  )
}
