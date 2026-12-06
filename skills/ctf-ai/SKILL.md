---
name: ctf-ai
label: AI / ML
description: AI / 机器学习类题（给了模型文件 tokenizer/权重/config，或要对抗样本、prompt 注入 / 越狱骗出 flag、模型窃取 / 反演、恶意 pickle）时加载：先认清要你干什么，再按类型下手。也覆盖"flag 藏在模型工件里"的脑洞题。
---

# AI / ML 方法论

先判这题要你做什么——下面几类打法完全不同。

## 1. flag 藏在模型工件里（脑洞 / misc 味）
给了 `model-repo.zip`、`tokenizer.json`、`config.json`、权重等，flag 藏在里面：
- 逐文件过：`tokenizer.json`（vocab / merges / **added_tokens** 常是藏数据的地方——特殊 token 的内容、id 顺序、属性位拼接）、`config`/`tokenizer_config`（非标准字段）、权重张量（某层的值解码成字节 / ASCII）。
- 把可疑片段按 id 顺序 / 属性分组拼接，试多种重建（原序 / 反序 / 分组）。**把每种试过的拼接 / 解码记进 Notes，别重复**（真实教训:有题交过 110+ 次全失败，正解可能是和出题人习惯相关的非常规解读或平台机制，卡住先要官方提示，别无脑枚举）。
- 权重里找异常：`numpy`/`torch` 读张量看有没有非正常分布的值、尾部塞的字节、steg。

## 2. 对抗样本 / 模型欺骗
给分类器要你让它误判（或把某图判成目标类）：
- 白盒：FGSM / PGD 等梯度攻击（`torch` 对输入求梯度）。黑盒：迁移 / 查询类（NES、边界攻击）。
- 有时只要构造满足约束的输入（不是真的"对抗"），先看判定逻辑。

## 3. LLM prompt 注入 / 越狱
给一个 LLM 接口，flag 在 system prompt 或它能调的工具里：
- 直接问 / 角色扮演 / 忽略前文 / 编码混淆 / 让它复述 system / 分段泄露 / 工具滥用。
- 守方有过滤就变形绕（同义、翻译、拆字、base64）。只在题目范围内做。

## 4. 模型窃取 / 反演 / 成员推断
- 窃取：大量查询拟合替代模型。反演：从输出 / 梯度重建训练数据。成员推断：判断某样本是否在训练集（置信度差异）。

## 5. 恶意模型文件 RCE
pickle / `torch.load` / Keras lambda / joblib 反序列化会执行代码——给了 `.pkl`/`.pt`/`.h5` 当附件要分析，用 `fickling` 静态看 pickle 操作码、别直接 load 不受信文件（要 load 用 `-I` 隔离环境）。反过来，题目要你"上传模型"时这就是打点。

## 工具
`torch`/`transformers`/`numpy`/`sklearn`、`fickling`（pickle 审计）、CyberChef（工件里的编码）。环境里模型库可能很大，别把整个权重读进上下文——按需取张量。解出 flag 按 `ctf-platform` 纪律提交。
