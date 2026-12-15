const DEFAULT_WIDTH = 1320;
const DEFAULT_HEIGHT = 860;
// Allow side-by-side windows on scaled displays. The sidebar floats below 741 CSS pixels.
const MIN_WIDTH = 560;
const MIN_HEIGHT = 600;

function workArea(display) {
    const area = display?.workArea;
    if (!area || ![area.x, area.y, area.width, area.height].every(Number.isFinite)
        || area.width < 1 || area.height < 1)
        return null;
    return { x: Math.round(area.x), y: Math.round(area.y), width: Math.floor(area.width), height: Math.floor(area.height) };
}

const dimension = (value, fallback) => Number.isFinite(value) && value >= 1 ? Math.round(value) : fallback;
const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

/** Restore saved DIP bounds against the current displays, without depending on Electron. */
export function restoreWindowBounds(saved, displays, primaryDisplay) {
    const prefs = saved && typeof saved === 'object' ? saved : {};
    const areas = (Array.isArray(displays) ? displays : []).map(workArea).filter(Boolean);
    const primary = workArea(primaryDisplay) ?? areas[0] ?? { x: 0, y: 0, width: 1920, height: 1080 };
    const requestedWidth = dimension(prefs.width, DEFAULT_WIDTH);
    const requestedHeight = dimension(prefs.height, DEFAULT_HEIGHT);
    const hasPosition = Number.isFinite(prefs.x) && Number.isFinite(prefs.y);
    let area = primary;
    let overlap = 0;
    if (hasPosition) {
        for (const candidate of areas) {
            const width = Math.max(0, Math.min(prefs.x + requestedWidth, candidate.x + candidate.width) - Math.max(prefs.x, candidate.x));
            const height = Math.max(0, Math.min(prefs.y + requestedHeight, candidate.y + candidate.height) - Math.max(prefs.y, candidate.y));
            if (width * height > overlap) {
                area = candidate;
                overlap = width * height;
            }
        }
    }
    const minWidth = Math.min(MIN_WIDTH, area.width);
    const minHeight = Math.min(MIN_HEIGHT, area.height);
    const width = clamp(requestedWidth, minWidth, area.width);
    const height = clamp(requestedHeight, minHeight, area.height);
    const x = overlap ? clamp(Math.round(prefs.x), area.x, area.x + area.width - width)
        : area.x + Math.floor((area.width - width) / 2);
    const y = overlap ? clamp(Math.round(prefs.y), area.y, area.y + area.height - height)
        : area.y + Math.floor((area.height - height) / 2);
    return { x, y, width, height, minWidth, minHeight, maximized: prefs.maximized === true };
}
