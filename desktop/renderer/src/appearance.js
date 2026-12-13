// @ts-check
/** @param {{fontSize:number, transcriptFont:string, width:string, motion:string, view?:string, accent?:string}} p */
export function applyAppearance(p) {
    const d = document.documentElement;
    d.style.setProperty('--fs', `${p.fontSize}px`);
    d.dataset.font = p.transcriptFont;
    d.dataset.width = p.width;
    d.dataset.motion = p.motion;
    d.dataset.view = p.view ?? 'normal';
    d.dataset.accent = p.accent || '';
}
