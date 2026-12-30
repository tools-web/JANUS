// 2.45.0：对话报错卡片上下文恢复动作分类器（纯零依赖，无 LLM 开销）

/** 根据报错文本返回最贴切的 1-Click 恢复操作芯片（用于 Transcript error notice 卡片） */
export function classifyErrorRecoveryActions(errorText = '') {
    const msg = String(errorText ?? '').trim();
    if (!msg)
        return [];
    const out = [];
    const add = (id, label, iconName) => {
        if (!out.some(x => x.id === id))
            out.push({ id, label, icon: iconName });
    };

    // 1. 余额 / 额度耗尽（DeepSeek 402 / GLM 1113·1308·1310 / quota）
    if (/\b402\b|余额不足|insufficient.*balance|quota|额度已用完|1113|1308|1310|1316|1317/i.test(msg)) {
        add('switch-model', '切换模型 / 备用服务', 'spark');
        add('open-providers', '打开模型服务设置', 'settings');
        return out;
    }

    // 2. API Key / 鉴权失效（401 / 403 / 1000）
    if (/\b401\b|\b403\b|api.?key|身份验证失败|unauthorized|invalid.*key|鉴权|无权限/i.test(msg)) {
        add('open-providers', '检查模型与 API Key', 'settings');
        add('retry', '修改后重试', 'refresh');
        return out;
    }

    // 3. 上下文超限 / 请求体过大（413 / context overflow）
    if (/上下文|context\s*(?:length|window|limit|overflow)|too\s+large|\b413\b|maximum\s+context|token\s*上限/i.test(msg)) {
        add('prune', '清理早期工具输出 (/prune)', 'zap');
        add('compact', '压缩对话历史 (/compact)', 'layers');
        add('retry', '重试', 'refresh');
        return out;
    }

    // 4. DeepSeek reasoning_content / 参数不兼容（400 / 422）
    if (/reasoning_content|\b422\b|invalid.*param|不兼容/i.test(msg)) {
        add('compact', '压缩历史再试', 'layers');
        add('open-providers', '检查模型配置', 'settings');
        return out;
    }

    // 5. 限流 / 高负载 / 超时 / 断流（429 / 503 / network）
    if (/\b429\b|\b503\b|\b502\b|\b504\b|过载|繁忙|超时|timed?\s*out|断线|连接中断|rate\s*limit|overloaded/i.test(msg)) {
        add('retry', '立即重试', 'refresh');
        add('switch-model', '临时切换模型', 'spark');
        return out;
    }

    return out;
}
