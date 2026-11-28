// Pure drawing + level helpers (no Shell imports, so they can be tested outside gnome-shell).

export const COLORS = {
    ok: [0.34, 0.89, 0.54],        // green
    medium: [0.96, 0.76, 0.07],    // yellow
    low: [1.0, 0.48, 0.39],        // red
};

// th = {low, medium}: at or below `low` -> red, at or below `medium` -> yellow, else green.
export function levelOf(pct, th) {
    if (pct === null || pct === undefined) return null;
    if (pct <= th.low) return 'low';
    if (pct <= Math.max(th.medium, th.low)) return 'medium';
    return 'ok';
}

export const levelColor = (pct, th) => COLORS[levelOf(pct, th) ?? 'ok'];

export function roundedRect(cr, x, y, w, h, r) {
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

// Horizontal (fills left to right) or vertical (fills bottom to top) pill bar.
export function paintBar(cr, w, h, pct, color, vertical) {
    roundedRect(cr, 0.5, 0.5, w - 1, h - 1, (Math.min(w, h) - 1) / 2);
    cr.setSourceRGBA(1, 1, 1, 0.28);
    cr.fillPreserve();
    cr.clip();
    const [R, G, B] = color;
    cr.setSourceRGBA(R, G, B, 1);
    if (vertical) cr.rectangle(0, h * (1 - pct / 100), w, h * pct / 100);
    else cr.rectangle(0, 0, w * pct / 100, h);
    cr.fill();
}

// Progress ring, clockwise from 12 o'clock.
export function paintRing(cr, w, h, pct, color, lineWidth, round = true) {
    const r = Math.min(w, h) / 2 - lineWidth / 2 - 0.5;
    cr.setLineWidth(lineWidth);
    cr.setLineCap(round ? 1 : 0);     // cairo LINE_CAP_ROUND = 1
    cr.setSourceRGBA(1, 1, 1, 0.22);
    cr.arc(w / 2, h / 2, r, 0, 2 * Math.PI);
    cr.stroke();
    if (pct !== null && pct > 0) {
        const [R, G, B] = color;
        cr.setSourceRGBA(R, G, B, 1);
        cr.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(pct, 100) / 100);
        cr.stroke();
    }
}
