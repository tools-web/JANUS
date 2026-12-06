// 2.6.1：Solo 数据目录（~/.solo）统一在这里算。
// node --test 跑的测试进程（运行器会设 NODE_TEST_CONTEXT）里没指定 SOLO_HOME 时，改用本进程专属的临时目录。
// 以前有测试直接 new Manager()：按用户真实的 ~/.solo/config.json 把所有 MCP（包括带密钥的远程服务）连了一遍、
// 改写真实的 MCP 工具缓存；还有测试往真实 ~/.solo 写 tool-output、shims、tmp。正式运行（Electron / CLI）不受影响。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let cleanupHooked = false;

export function testSoloHome(pid = process.pid) {
    return path.join(os.tmpdir(), `solo-test-home-${pid}`);
}

export function resolveSoloHome(env = process.env) {
    if (env.SOLO_HOME)
        return env.SOLO_HOME;
    if (!env.NODE_TEST_CONTEXT)
        return path.join(os.homedir(), '.solo');
    const dir = testSoloHome();
    // 写回环境变量：之后再算、以及测试起的子进程（内置 MCP 服务器、CLI）都落到同一个目录
    env.SOLO_HOME = dir;
    if (env === process.env && !cleanupHooked) {
        cleanupHooked = true;
        process.once('exit', () => {
            // 目录按进程号专属，只由建它的进程清（子进程继承了 SOLO_HOME，不会走到这里）
            try {
                fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
            }
            catch { }
        });
    }
    return dir;
}
