// A vector illustration keeps the hero sharp without fetching external assets.
export function Stadium() {
  return (
    <svg className="stadium" viewBox="0 0 760 360" fill="none" aria-hidden="true">
      <defs>
        <radialGradient id="sky" cx=".68" cy="1" r=".72">
          <stop stopColor="var(--mint)" stopOpacity=".62" />
          <stop offset=".6" stopColor="var(--teal)" />
          <stop offset="1" stopColor="var(--midnight)" />
        </radialGradient>
        <radialGradient id="leather" cx=".32" cy=".16" r=".86">
          <stop stopColor="var(--ivory)" />
          <stop offset=".38" stopColor="var(--mint)" />
          <stop offset=".76" stopColor="var(--teal)" />
          <stop offset="1" stopColor="var(--midnight)" />
        </radialGradient>
        <pattern id="lights" width="8" height="8" patternUnits="userSpaceOnUse">
          <circle cx="4" cy="4" r="2.9" fill="var(--ivory)" />
        </pattern>
        <pattern id="stands" width="15" height="7" patternUnits="userSpaceOnUse">
          <path stroke="var(--mint)" strokeWidth="2" d="M1 2h2m7 3h3" />
        </pattern>
        <pattern id="dots" width="4" height="4" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r=".85" fill="var(--midnight)" />
        </pattern>
        <g id="tower">
          <path d="M-4 12l-5 173h18L4 12" fill="var(--midnight)" stroke="var(--teal)" />
          <rect x="-44" y="-20" width="88" height="40" fill="var(--midnight)" />
          <rect x="-40" y="-16" width="80" height="32" fill="url(#lights)" />
        </g>
        <linearGradient id="fade">
          <stop stopColor="var(--midnight)" />
          <stop offset="1" stopColor="var(--midnight)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path fill="url(#sky)" d="M0 0h760v360H0z" />
      <g stroke="var(--mint)" strokeOpacity=".16">
        {[130, 154, 182, 216, 256, 302].map(r => <circle key={r} cx="476" cy="167" r={r} />)}
      </g>
      <g fill="var(--mint)" opacity=".08">
        <path d="M675 103L488 360H320zM236 176l250 184H360z" />
      </g>
      <use href="#tower" transform="translate(670 98) rotate(-16)" />
      <use href="#tower" transform="translate(238 176) rotate(13) scale(.72)" />
      <path d="M0 298Q500 365 760 194V360H0Z" fill="var(--midnight)" />
      <path d="M0 298Q500 365 760 194V360H0Z" fill="url(#stands)" opacity=".46" />
      <path d="M0 290Q500 364 760 186M0 320Q500 387 760 228M0 340Q500 420 760 266"
        stroke="var(--midnight)" strokeWidth="13" />
      <path d="M0 290Q500 364 760 186M0 320Q500 387 760 228M0 340Q500 420 760 266"
        stroke="var(--mint)" strokeWidth="2" opacity=".65" />
      <path d="M0 360Q570 409 760 308V360Z" fill="var(--teal)" />
      <g transform="rotate(-24 475 158)">
        <path d="M-60 127L472 52V259L120 225 418 182Z" fill="var(--mint)" opacity=".13" />
        <path d="M80 114L470 53 405 79ZM192 189L430 195 440 211Z" fill="var(--mint)" />
        <path d="M0 169L442 136 400 156Z" fill="var(--sand)" />
        <path d="M10 105L408 49M104 235L448 255M204 126L440 95" stroke="var(--mint)" strokeWidth="2" />
        <path d="M258 216L394 226M304 51L411 35" stroke="var(--sand)" strokeWidth="3" />
      </g>
      <g transform="translate(474 157) rotate(36)">
        <circle r="107" fill="url(#leather)" stroke="var(--mint)" strokeWidth="1.5" />
        <circle r="105" fill="url(#dots)" opacity=".27" />
        <path d="M-4-106C-95-58-95 58-4 106Q-112 30-4-106" fill="var(--ivory)" opacity=".14" />
        <path d="M0-107C-58-66-58 66 0 107" stroke="var(--midnight)" strokeWidth="6" />
        <path d="M0-107C-58-66-58 66 0 107" stroke="var(--mint)" strokeWidth="2" />
        {[-22,-14,-7,7,14,22].map((x) => (
          <path key={x} d={`M0-106C${-58+x*1.33}-66 ${-58+x*1.33} 66 0 106`}
            stroke={x < 0 ? "var(--teal)" : "var(--midnight)"} strokeWidth="3.6" strokeDasharray="5 3" />
        ))}
        <path d="M-86-48Q-104-4-84 46" stroke="var(--ivory)" strokeWidth="3" opacity=".5" />
      </g>
      <path d="M0 0h280v360H0z" fill="url(#fade)" />
    </svg>
  );
}
