import { stat, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { FORENSICS_TOOLS, clearToolPathCache, saveForensicsConfig } from '../../src/forensics-env.js';

// Keep file selection in the main process. The renderer supplies only a catalog ID.
export async function chooseExistingTool(dialog, owner, id) {
    const spec = FORENSICS_TOOLS.find(item => item.id === id);
    if (!spec) throw new Error('未知工具，请刷新工具列表');
    const windows = process.platform === 'win32';
    const strict = id === 'sevenzip' || id === 'sqlite3';
    const commands = id === 'sevenzip' ? ['7z', '7zz'] : [spec.cmd];
    const expected = commands.map(cmd => windows && strict ? cmd + '.exe' : cmd).join(' / ');
    const extensions = strict ? ['exe'] : ['exe', 'cmd', 'bat', 'com', 'py', 'jar', 'ps1'];
    const { canceled, filePaths } = await dialog.showOpenDialog(owner, {
        title: '添加已有工具 · ' + spec.label + '（' + expected + '）',
        properties: ['openFile'],
        filters: windows ? [{ name: '工具程序', extensions }] : undefined,
    });
    if (canceled || !filePaths.length) return null;
    const file = filePaths[0];
    const info = await stat(file).catch(() => null);
    if (!path.isAbsolute(file) || !info?.isFile() || !info.size)
        throw new Error('请选择已存在、非空的工具文件');
    const { base, name, ext } = path.parse(file);
    if (windows && !extensions.includes(ext.slice(1).toLowerCase()))
        throw new Error('请选择工具程序，支持 ' + extensions.join(' / '));
    if (!windows) await access(file, constants.X_OK);
    const matches = commands.some(cmd => windows
        ? name.toLowerCase() === cmd.toLowerCase() : base === cmd);
    if (strict && !matches) throw new Error('请选择 ' + expected + '，请勿选择安装包或图形界面程序');
    if (!matches) {
        const { response } = await dialog.showMessageBox(owner, {
            type: 'question', buttons: ['取消', '使用此文件'], defaultId: 0, cancelId: 0,
            message: '将此文件用于 ' + spec.label + '？',
            detail: '通常使用的命令是 ' + expected + '。文件名不同，请确认来源可信且程序匹配。\n' + file,
        });
        if (response !== 1) return null;
    }
    saveForensicsConfig({ tools: { [id]: file } });
    clearToolPathCache();
    return { id, path: file, source: 'config', found: true };
}
