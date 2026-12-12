/**
 * Group icons: a rounded square in the group's color with a simple shape cut out of it.
 *
 * Each glyph is SVG markup on a 24×24 grid, drawn into a mask: black cuts the shape out of the
 * colored block, white puts color back (for details inside a cut-out). Groups without a glyph get
 * the first letter of their name cut out instead.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const CUT = 'fill="#000"';
const LINE = (w: number) => `fill="none" stroke="#000" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"`;
const KEEP = 'fill="#fff"';

export const GROUP_GLYPHS: Record<string, string> = {
  // ---- state groups
  // a seesaw: tips either way
  swing_states: `<path ${LINE(2.6)} d="M4.5 9.2 L19.5 13.2"/><path ${CUT} d="M12 11.6 L16.4 19.5 H7.6 Z"/>`,
  // a saxophone: mouthpiece and neck, a J-shaped body with keys, and a bell opening upward
  african_american: `<path ${LINE(1.8)} d="M6.4 3.6 L9.6 6.4"/>`
    + `<path ${LINE(3.6)} d="M9.6 6.4 V14.2 C9.6 19 16.2 19.4 16.6 14.4"/>`
    + `<path ${CUT} d="M13.9 15 L13.6 10.2 H20.2 L19 15 Z"/>`
    + `<circle ${KEEP} cx="9.6" cy="8.8" r=".85"/><circle ${KEEP} cx="9.6" cy="11.4" r=".85"/><circle ${KEEP} cx="9.6" cy="14" r=".85"/>`,
  // a factory with a saw-tooth roof and a chimney
  manufacturing: `<path ${CUT} d="M4 19.5 V11 L9 13.8 V11 L14 13.8 V4.8 H18.6 V19.5 Z"/>`,
  // a sprout
  agriculture: `<path ${LINE(2.2)} d="M12 20 V11"/><path ${CUT} d="M12 13.4 C7.4 13.4 5.2 10.4 5.2 6.8 C9.8 6.8 12 9.4 12 13.4 Z"/>`
    + `<path ${CUT} d="M12 11.2 C16.6 11.2 18.8 8.2 18.8 4.6 C14.2 4.6 12 7.2 12 11.2 Z"/>`,
  // a pair of crossed maracas
  latino: `<path ${LINE(2.2)} d="M10.3 11.6 L14.2 19.8 M13.7 11.6 L9.8 19.8"/>`
    + `<ellipse ${CUT} cx="8.2" cy="7.6" rx="3.5" ry="4.3" transform="rotate(-26 8.2 7.6)"/>`
    + `<ellipse ${CUT} cx="15.8" cy="7.6" rx="3.5" ry="4.3" transform="rotate(26 15.8 7.6)"/>`
    + `<path fill="none" stroke="#fff" stroke-width="1.1" d="M5.6 8.9 L10.5 6.5 M18.4 8.9 L13.5 6.5"/>`,
  // a microchip
  high_tech: `<rect ${CUT} x="7.6" y="7.6" width="8.8" height="8.8" rx="1.6"/><rect ${KEEP} x="10.4" y="10.4" width="3.2" height="3.2" rx=".5"/>`
    + `<path ${LINE(1.9)} d="M10 4.4 V6.4 M14 4.4 V6.4 M10 17.6 V19.6 M14 17.6 V19.6 M4.4 10 H6.4 M4.4 14 H6.4 M17.6 10 H19.6 M17.6 14 H19.6"/>`,
  // a mortarboard
  town_and_gown: `<path ${CUT} d="M7 12 V16 C7 18.8 17 18.8 17 16 V12 Z"/>`
    + `<path ${CUT} stroke="#fff" stroke-width="1.4" stroke-linejoin="round" d="M12 4.8 L21.6 9.9 L12 15 L2.4 9.9 Z"/>`,
  // a container ship
  export_driven: `<path ${CUT} d="M3.4 14.4 H20.6 L17.8 19.2 H6.2 Z"/><rect ${CUT} x="6.4" y="9" width="5.1" height="4.2" rx=".6"/>`
    + `<rect ${CUT} x="12.5" y="9" width="5.1" height="4.2" rx=".6"/><rect ${CUT} x="9.45" y="4.6" width="5.1" height="3.6" rx=".6"/>`,
  // a magnolia blossom
  old_south: [0, 1, 2, 3, 4].map((k) => {
    const a = (-90 + 72 * k) * Math.PI / 180;
    return `<circle ${CUT} cx="${(12 + 4.4 * Math.cos(a)).toFixed(2)}" cy="${(12.4 + 4.4 * Math.sin(a)).toFixed(2)}" r="3.3"/>`;
  }).join('') + `<circle ${KEEP} cx="12" cy="12.4" r="1.9"/>`,
  // an oil drop
  oil_and_gas: `<path ${CUT} d="M12 3.8 C12 3.8 5.8 10.9 5.8 14.6 A6.2 6.2 0 0 0 18.2 14.6 C18.2 10.9 12 3.8 12 3.8 Z"/>`,

  // ---- national groups
  // a phone
  youth_vote: `<rect ${CUT} x="7.4" y="3.6" width="9.2" height="16.8" rx="2.2"/><rect ${KEEP} x="9.2" y="6" width="5.6" height="10.4" rx=".6"/>`,
  // a columned institution
  big_conservative: `<path ${CUT} d="M12 3.6 L20.4 8.4 H3.6 Z"/><rect ${CUT} x="5.4" y="9.8" width="2.7" height="6.8"/>`
    + `<rect ${CUT} x="10.65" y="9.8" width="2.7" height="6.8"/><rect ${CUT} x="15.9" y="9.8" width="2.7" height="6.8"/><rect ${CUT} x="3.8" y="17.8" width="16.4" height="2.5"/>`,
  // a pine tree
  labor_environment: `<path ${CUT} d="M12 3.6 L18.2 11.4 H14.9 L19.2 17 H4.8 L9.1 11.4 H5.8 Z"/><rect ${CUT} x="10.75" y="16" width="2.5" height="4.4"/>`,
  // a cross
  evangelicals: `<path ${CUT} d="M10.6 3.8 H13.4 V8.2 H17.6 V11 H13.4 V20.2 H10.6 V11 H6.4 V8.2 H10.6 Z"/>`,
  // the Venus sign
  womens_movement: `<circle ${LINE(2.5)} cx="12" cy="9.2" r="4.5"/><path ${LINE(2.5)} d="M12 13.7 V20.4 M8.7 17.3 H15.3"/>`,
  // a target
  gun_lobby: `<circle ${LINE(2.1)} cx="12" cy="12" r="6"/><circle ${CUT} cx="12" cy="12" r="1.7"/>`
    + `<path ${LINE(2.1)} d="M12 3.4 V7.6 M12 16.4 V20.6 M3.4 12 H7.6 M16.4 12 H20.6"/>`,
};

let maskCount = 0;

/** The icon for a group, as an inline SVG (size it with CSS; the class is `gicon`). */
export function groupIcon(id: string, color: string, name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'gicon');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', name);
  svg.dataset.tip = name; // shown at once by the page's hover tip (a <title> tooltip takes a second)
  const maskId = `gicon-mask-${++maskCount}`;
  const glyph = GROUP_GLYPHS[id]
    ?? `<text x="12" y="16.6" font-size="13" font-weight="800" text-anchor="middle" font-family="system-ui, sans-serif" fill="#000">${escapeXml((name.trim()[0] ?? '?').toUpperCase())}</text>`;
  svg.innerHTML = `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/>${glyph}</mask>`
    + `<rect width="24" height="24" rx="5" fill="${escapeXml(color)}" mask="url(#${maskId})"/>`;
  return svg;
}

function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
