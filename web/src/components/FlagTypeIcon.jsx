
const shapes = {
  circle: <circle cx="12" cy="12" r="9" />,
  square: <rect x="3" y="3" width="18" height="18" rx="2" />,
  triangle: <path d="M12 2 23 21H1Z" />,
  diamond: <path d="m12 1 11 11-11 11L1 12Z" />,
  star: <path d="m12 1 3.4 7 7.6 1.1-5.5 5.4 1.3 7.5L12 18.4 5.2 22l1.3-7.5L1 9.1 8.6 8Z" />,
  flag: <path d="M4 2h2v2h14l-3 5 3 5H6v8H4Z" />,
  bell: <path d="M12 2a2 2 0 0 1 2 2c4 1 5 4 5 8v4l2 3H3l2-3v-4c0-4 1-7 5-8a2 2 0 0 1 2-2m-3 19h6a3 3 0 0 1-6 0" />,
  check: <path d="m2 12 3-3 5 5L20 3l3 3-13 15Z" />,
  plus: <path d="M10 2h4v8h8v4h-8v8h-4v-8H2v-4h8Z" />,
  heart: <path d="M12 22 3 13C-5 5 6-3 12 5c6-8 17 0 9 8Z" />,
  alert: <><path d="M12 1 23 22H1Z" /><path d="M11 7h2v8h-2zm0 10h2v2h-2z" fill="white" /></>,
};
export default function FlagTypeIcon({ type, small = false, label }) {
  return <span className={`mark configured-mark${small ? ' mark-small' : ''}`} role="img" aria-label={label || type.name} style={{ color: type.color }}>
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">{shapes[type.icon] || shapes.circle}</svg>
  </span>;
}
