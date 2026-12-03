// Positive Quadrant Technologies brand: circular "quadrant" mark + wordmark.
const TEAL = '#2ba3a2';
const TEAL_ON_DARK = '#46c2c0';
const GREY = '#565658';

/** Circular mark: double ring, four-way teal arrows, "++" in the positive (top-right) quadrant. */
export function LogoMark({ className = 'size-10' }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <circle cx="32" cy="32" r="30.6" fill="#ffffff" stroke={GREY} strokeWidth="2.4" />
      <circle cx="32" cy="32" r="26.4" fill="none" stroke={GREY} strokeWidth="1.5" />
      <path d="M32 16v32M16 32h32" stroke={TEAL} strokeWidth="3.6" />
      <path
        d="M32 11.2l-3.9 6.3h7.8zM32 52.8l-3.9-6.3h7.8zM11.2 32l6.3-3.9v7.8zM52.8 32l-6.3-3.9v7.8z"
        fill={TEAL}
        stroke={TEAL}
        strokeWidth="0.8"
        strokeLinejoin="round"
      />
      <path d="M38.6 22.4h3.4M40.3 20.7v3.4M43.8 22.4h3.4M45.5 20.7v3.4" stroke={GREY} strokeWidth="1.2" />
    </svg>
  );
}

/**
 * Wordmark set like the company logo: every line is stretched to the same
 * width (textLength), so the letter-spacing of the smaller lines grows.
 */
export function Wordmark({ light = false, tagline = true, className = 'h-8' }) {
  return (
    <svg
      viewBox={`0 0 200 ${tagline ? 39 : 30}`}
      className={`font-logo ${className}`}
      role="img"
      aria-label="Positive Quadrant Technologies"
    >
      <text x="0" y="14" textLength="200" lengthAdjust="spacingAndGlyphs" fontSize="18.5" fontWeight="600" fill={light ? TEAL_ON_DARK : TEAL}>
        POSITIVE QUADRANT
      </text>
      <text x="1" y="28.3" textLength="198" lengthAdjust="spacing" fontSize="11.5" fontWeight="600" fill={light ? '#ffffff' : GREY}>
        TECHNOLOGIES
      </text>
      {tagline && (
        <text x="1" y="37.6" textLength="198" lengthAdjust="spacing" fontSize="7" fontWeight="600" fill={light ? '#b3bfcc' : '#6d6d6e'}>
          SERVING INFORMATION WORLDWIDE
        </text>
      )}
    </svg>
  );
}

const SIZES = {
  sm: { mark: 'size-9', text: 'h-[25px]' },
  md: { mark: 'size-11', text: 'h-[30px]' },
  lg: { mark: 'size-14', text: 'h-[38px]' },
};

export function Logo({ light = false, subtitle = true, size = 'md' }) {
  const s = SIZES[size] ?? SIZES.md;
  return (
    <div className="flex items-center gap-3">
      <LogoMark className={`${s.mark} shrink-0 ${light ? 'drop-shadow-lg' : 'drop-shadow-sm'}`} />
      <Wordmark light={light} tagline={subtitle} className={`${s.text} w-auto shrink-0`} />
    </div>
  );
}
