/** MIYOU의 고리. 앱 아이콘(assets-src/icon/make_icon.py)과 같은 모양이다. 두 목소리가 만나 하나의 고리가 된다. */
export function Logo({ size = 48 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 100 100" fill="none" aria-hidden="true"
      strokeWidth="19" strokeLinecap="round">
      <path d="M39.4 78.8 A31 31 0 0 1 50 19" stroke="#1450E8" />
      <path d="M50 19 A31 31 0 0 1 60.6 78.8" stroke="#36A3FF" />
    </svg>
  )
}
