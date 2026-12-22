// The light moves with the folds. Blur only the small highlights, never the album art.
export default function Silk() {
  return (
    <svg className="silk" viewBox="0 0 900 600" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="satin" x1="0%" y1="20%" x2="95%" y2="62%">
          <stop stopColor="var(--silk-base, #0d0e13)" />
          <stop offset=".18" stopColor="var(--silk-fold, #14151b)" />
          <stop offset=".33" stopColor="color-mix(in srgb, currentColor 38%, var(--silk-shade, #24242c))" />
          <stop offset=".42" stopColor="color-mix(in srgb, currentColor 60%, var(--silk-gleam, #dddce6))" />
          <stop offset=".46" stopColor="color-mix(in srgb, currentColor 52%, var(--silk-crease, #474750))" />
          <stop offset=".54" stopColor="var(--silk-shade-2, #292a32)" />
          <stop offset=".66" stopColor="var(--silk-edge, #101015)" />
          <stop offset=".85" stopColor="var(--silk-ridge, #373640)" />
          <stop offset="1" stopColor="var(--silk-edge, #101015)" />
        </linearGradient>
        <linearGradient id="pearl" x1="20%" y1="92%" x2="76%" y2="14%">
          <stop stopColor="var(--silk-depth, #09090c)" />
          <stop offset=".3" stopColor="var(--silk-inner, #121219)" />
          <stop offset=".46" stopColor="color-mix(in srgb, currentColor 55%, var(--silk-pearl-shadow, #30303a))" />
          <stop offset=".52" stopColor="color-mix(in srgb, currentColor 32%, var(--silk-pearl, #f8f6ff))" />
          <stop offset=".57" stopColor="color-mix(in srgb, currentColor 60%, var(--silk-pearl-ridge, #62616a))" />
          <stop offset=".67" stopColor="var(--silk-slope, #302f38)" />
          <stop offset=".9" stopColor="var(--silk-edge, #101015)" />
          <stop offset="1" stopColor="var(--silk-ridge, #373640)" />
        </linearGradient>
        <linearGradient id="edge">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".32" stopColor="#fff" stopOpacity=".84" />
          <stop offset=".67" stopColor="currentColor" stopOpacity=".55" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <filter id="soft"><feGaussianBlur stdDeviation="8" /></filter>
        <filter id="haze"><feGaussianBlur stdDeviation="21" /></filter>
      </defs>
      <g className="silk-back">
        <path fill="url(#satin)" d="M75-100C201 237 377 151 530 350S620 547 575 736L820 703C724 497 943 355 566 173S373 6 439-97Z" />
        <path fill="none" stroke="url(#edge)" strokeWidth="13" filter="url(#soft)"
          d="M111-56C192 200 448 169 552 379S560 565 628 658" />
      </g>
      <g className="silk-front">
        <path fill="url(#pearl)" d="M449-100C18 253 382 356 349 707L616 728C494 371 868 245 460 87Q349 43 555-83Z" />
        <path fill="none" stroke="url(#edge)" strokeWidth="4"
          d="M441-102C12 254 378 357 345 707" />
        <path fill="none" stroke="url(#edge)" strokeWidth="36" filter="url(#haze)"
          d="M492-42C106 269 404 310 394 645" />
        <path fill="none" stroke="url(#edge)" strokeWidth="26" filter="url(#soft)"
          d="M532-64C259 110 671 89 646 284S442 418 567 645" />
        <path fill="none" stroke="currentColor" strokeWidth="28" opacity=".8" filter="url(#haze)"
          d="M192 49C387 220 706 94 599 341S353 358 480 681" />
      </g>
    </svg>
  )
}
