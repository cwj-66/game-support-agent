/** The product mark: a message with two lines of text, same drawing as the favicon. */
export default function BrandMark({ size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false" className="brand-mark">
      <path fill="var(--accent)" d="M7 4h18a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H14l-6.4 5.1c-.7.5-1.6 0-1.6-.8V24a4 4 0 0 1-4-4V9a5 5 0 0 1 5-5Z" />
      <path fill="var(--on-accent)" d="M9 11.5h14v2.4H9zM9 16.5h9v2.4H9z" />
    </svg>
  )
}
