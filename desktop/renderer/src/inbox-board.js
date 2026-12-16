// @ts-check
/** @typedef {import('./inbox-model.js').Entry} Entry */
/** @typedef {Entry['bucket']} Bucket */
/** @typedef {{id:Bucket,total:number,rows:Entry[]}} Column */

/** @type {readonly Bucket[]} */
const lanes = ['waiting', 'running', 'recover', 'finished'];
export const boardPageSize = 12;

/** Paginate each status independently so a busy queue cannot hide results.
 * @param {Entry[]} rows
 * @param {{ filter?:Bucket|'all', limits?:Partial<Record<Bucket,number>> }} [options]
 * @returns {Column[]}
 */
export function boardColumns(rows, { filter = 'all', limits = {} } = {}) {
    const columns = lanes.filter(id => filter === 'all' || filter === id);
    return columns.map(id => {
        const n = limits[id] ?? 0;
        const limit = Number.isSafeInteger(n) && n > 0 ? n : boardPageSize;
        const items = rows.filter(row => row.bucket === id);
        return { id, total: items.length, rows: items.slice(0, limit) };
    });
}

/** Arrow navigation follows visible, actionable cards, never a hidden page.
 * @param {Column[]} columns
 * @param {string} id
 * @param {string} key
 * @param {number} [width] Number of cards per row in the single-status grid.
 * @returns {string|null}
 */
export function boardNeighbor(columns, id, key, width = 1) {
    if (columns.length === 1 && Number.isSafeInteger(width) && width > 1) {
        const { rows } = columns[0];
        const index = rows.findIndex(r => r.id === id && !r.managed);
        if (index < 0) return null;
        const delta = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 :
            key === 'ArrowDown' ? width : key === 'ArrowUp' ? -width : 0;
        if (!delta) return null;
        for (let i = index + delta; i >= 0 && i < rows.length; i += delta) {
            if (Math.abs(delta) === 1 && Math.floor(i / width) !== Math.floor(index / width)) break;
            if (!rows[i].managed) return rows[i].id;
        }
        return null;
    }
    const items = columns.map(c => c.rows.filter(row => !row.managed));
    const col = items.findIndex(lane => lane.some(r => r.id === id));
    if (col < 0) return null;
    const index = items[col].findIndex(r => r.id === id);
    if (key === 'ArrowUp' || key === 'ArrowDown')
        return items[col][index + (key === 'ArrowUp' ? -1 : 1)]?.id ?? null;
    if (key !== 'ArrowRight' && key !== 'ArrowLeft') return null;
    const delta = key === 'ArrowRight' ? 1 : -1;
    for (let i = col + delta; i >= 0 && i < items.length; i += delta) {
        if (items[i].length) return items[i][Math.min(index, items[i].length - 1)].id;
    }
    return null;
}
