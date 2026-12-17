import './wideSilk.css'

// The central Silk defines the shared gradients so all three folds catch the same light.
export default function WideSilk() {
  return (
    <div className="wide-silk" aria-hidden="true">
      <svg className="silk-west" viewBox="0 0 900 600" preserveAspectRatio="none" focusable="false">
        <g className="silk-distance">
          <path fill="url(#satin)" d="M-120 625C97 98 351 556 560-105H77C310 204 91 217-120 296Z" />
          <path fill="url(#edge)" d="M-91 480C51 247 266 410 434 150C285 428 54 263-91 480" />
        </g>
        <g className="silk-near">
          <path fill="url(#pearl)" d="M-130 359C142 523 144 114 401 263S698 536 1010 235L1010 590C462 839 517 257 234 385S96 648-130 673Z" />
          <path fill="url(#edge)" d="M-48 389C153 423 176 135 401 263S683 548 966 276C683 553 572 370 400 267S153 437-48 389" />
          <path fill="url(#edge)" opacity=".55" filter="url(#soft)"
            d="M70 404C230 351 191 194 396 281C205 241 213 415 70 404" />
          <path fill="url(#satin)" d="M-130 184C72 159 154 281 208 390S319 588 592 661H-130Z" />
          <path fill="url(#edge)" d="M-130 184C72 159 154 281 208 390S319 588 592 661C111 557 275 169-130 184" />
        </g>
      </svg>
      <svg className="silk-east" viewBox="0 0 900 600" preserveAspectRatio="none" focusable="false">
        <g className="silk-distance">
          <path fill="url(#pearl)" d="M-99 217C215 636 496 274 623-112H1060V378C701 130 423 726-99 426Z" />
          <path fill="url(#edge)" d="M86 383C351 503 584 148 635-127C593 192 329 519 86 383" />
        </g>
        <g className="silk-near">
          <path fill="url(#satin)" d="M-110 310C188 200 285 489 531 331S747 42 1044 222L1032 444C749 181 619 547 403 516S200 301-110 443Z" />
          <path fill="url(#edge)" d="M-110 310C188 200 285 489 531 331S747 42 1044 222C726 50 679 259 527 337S216 218-110 310" />
          <path fill="url(#edge)" opacity=".57" filter="url(#soft)"
            d="M334 395C524 429 610 214 749 191C590 257 575 459 334 395" />
          <path fill="url(#pearl)" d="M245 725C606 632 498 337 768 307S935 158 1099 12L1032 678Z" />
          <path fill="url(#edge)" d="M245 725C606 632 498 337 768 307S935 158 1099 12C939 172 1048 273 770 313S617 626 245 725" />
        </g>
      </svg>
    </div>
  )
}
