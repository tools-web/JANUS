/** Keep filesystem paths out of attachment labels while retaining the original value for processing. */
export function attachmentLabel(attachment) {
    const name = String(attachment?.name ?? attachment?.path ?? '文件');
    return name.replace(/\\/g, '/').split('/').filter(Boolean).at(-1) || name;
}

export function pathAttachment(attachment) {
    return attachment?.path && !attachment.image && attachment.text === undefined ? { ...attachment } : null;
}

export function attachmentOpenPath(attachment) {
    const file = String(attachment?.path ?? '');
    return /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(file) ? file : null;
}
