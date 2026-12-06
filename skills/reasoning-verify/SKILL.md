---
name: reasoning-verify
label: 可修订推理与独立复核
description: 复杂业务系统与多阶段安全测试的严谨推理闭环：版本化可修订证据图、能力依赖与版本门禁、多视角规划（explore / bizlogic / counter）、探索价值-成本启发式调度、禁止自证的三元组独立复核（基线 + 证明 + 负对照），以及可撤回的条件经验复用。
---

# 可修订安全推理与独立复核手册

> 本技能为 JANUS 原创工程实现（配套 `src/reasoning-engine.js` 与 `sapper-kb` MCP 17 工具；设计研究来源与 AGPLv3 边界记录见 `docs/agent-integration-sources.md`）。仅用于**明确授权**的安全研究、CTF 竞赛与测试环境。

## 为什么需要这套闭环？
复杂 Web / API 与多阶段攻防有三个典型陷阱：
1. **前提会变**：登录态过期、角色权限变化、早期判断被新证据推翻，但后续分支仍在基于旧前提盲跑。
2. **确认偏误**：只沿着第一眼看到的思路堆尝试次数，既忽略业务状态机与多租户边界，也没设计负对照和反例。
3. **发现自证**：把“第一次疑似触发异常的响应”直接当成已验证漏洞写进报告，事后无法复现。

---

## 五大核心工作流

### 1. 可修订的版本化事实 + 能力依赖（`graph_fact` / `graph_revise` / `graph_capability`）
- **带上下文记录事实**：涉及身份、多租户或不同环境的断言，务必传 `context: { app, principal, env, tenant }`，系统会自动检测同上下文下的矛盾断言（`contradictory_facts`）。
- **绝不直接抹除旧判断**：当新证据推翻或修正旧事实时，调用 `graph_revise(id, status="revised"|"invalidated"|"contested", reason=..., evidence_id=...)`：
  - 原内容自动归档进 `revisionHistory[]` 并递增 `version`；
  - 自动向下游**能力、意图、发现**级联写入 `needsRecheck: true`；
  - 若 `status="invalidated"`，关联能力自动 `revoked`、已验证发现降级为 `needs_evidence`、引用该事实的用户经验条目（`ukb*`）自动标记 `retracted`。
- **能力登记与版本门禁**：已验证的账号会话、角色权限、租户凭证、解密链或可达路由，用 `graph_capability` 登记为 `c001`（绑定 `fact_id`）。后续依赖该身份的意图通过 `requires: ["c001"]` 或固定版本 `requires: ["c001@v1"]` 声明前提——能力撤销或版本变化后，排队意图会自动被阻塞并在 `/verify` 与 `graph_audit` 中高亮。

### 2. 三视角并行规划（`explore` / `bizlogic` / `counter`）
把所有待验证方向统一提交进 `.janus-graph/intents/`，按 `perspective` 标注来源视角：
- **`explore`（常规探索，默认）**：指纹、已知 CVE、端口路由、常规注入与逆向分析（`scout` / 类别专家 / `general`）。
- **`bizlogic`（业务逻辑建模）**：角色矩阵、对象归属（IDOR/BOLA）、状态机跳步/回退、并发幂等与金额边界（派 `bizlogic` 子 Agent 或 `/bizlogic`）。
- **`counter`（反向假设规划）**：先提交与当前主流判断**相反**的独立假设、显式可证伪条件（`falsify_condition`）与负对照实验（派只读 `counter` 子 Agent 或 `/counter`）。

### 3. 探索价值 vs 执行成本可解释调度（`graph_schedule`）
调用 `mcp__sapper-kb__graph_schedule`（严格只读、零副作用）查看当前排队顺序与逐项加减分拆解：
- **正向因子**：有效事实前提、已就绪能力、可解锁新能力、明确 `falsify_condition`/`stop_condition`、上游修订待重核（`recheck_required`）、低份额视角配额均衡补偿、等待防饿死补偿。
- **负向因子**：重复尝试次数（`attempts`）衰减、已耗执行时间（`spent_minutes`）衰减、挂起状态、前置能力未就绪阻塞。
- **硬边界**：调度评分**仅是排队启发式元数据**，不代表漏洞存在概率，也不会作为新的业务证据自动唤醒循环。

### 4. 发现与独立复核闭环（`graph_finding` → `graph_verify_finding`）
严格区分 **发现登记（Discovery）** 与 **独立复核（Verification）**：
1. 发现疑似漏洞时，调用 `graph_finding(title, severity, origin_intent_id, origin_fact_id, ...)` 登记为 `draft`。
2. 另起一条**不同 ID** 的复核意图（如 `i_verify`，可派 `verifier` 子 Agent）。
3. 独立采集三条**互异且有效**的新鲜事实：
   - **`baseline_fact_id`**：正常基线响应（例如用户 A 访问自己订单返回 200）。
   - **`proof_fact_id`**：独立复现证明（**禁止复用 `origin_fact_id` 自证**，例如用户 A 访问用户 B 订单返回用户 B 敏感数据）。
   - **`negative_control_fact_id`**：负对照 / 边界检验（例如匿名/无效 Token 或不存在订单 ID 返回 401/403/404，排除缓存/公开接口/假回显）。
4. 调用 `graph_verify_finding(id, verdict="verified"|"not_reproduced"|"needs_evidence"|"invalidated", verifier_intent_id, baseline_fact_id, proof_fact_id, negative_control_fact_id)`。工具会在服务端硬拦截自证请求！

### 5. 有来源、适用条件与撤回机制的经验复用（`kb_add` / `kb_feedback`）
- 用 `kb_add` 沉淀新手法到 `~/.solo/sapper-kb/entries/ukb*.json` 时，附带 `preconditions`（适用前提）、`success_criteria`、`failure_criteria` 与 `evidence_refs`（来源事实 ID）。未独立验证的条件经验默认进入 `candidate` 状态。
- 新任务中复用经验前，必须先核对当前目标是否满足 `preconditions`；执行后用 `kb_feedback(id, outcome="effective"|"inapplicable"|"doubtful"|"contradicted", evidence_ref=...)` 回写反馈：
  - 出现 `doubtful` / `contradicted` 自动降级为 `caution`（检索权重下调）；
  - 连续 ≥2 次 `contradicted` 且无有效确认、或来源事实被 `graph_revise(status="invalidated")` 失效时，自动标记 `retracted` 并从默认检索隐藏。
- 内置 56 条 `kb001..kb056` 始终保持只读。

## 快捷桌面入口
- `/verify`：打开「推理验证与调度」面板（查看能力表、评分队列、发现三元组复核状态与覆盖矩阵）。
- `/bizlogic [目标]`：派 `bizlogic` 业务建模师梳理角色/状态机/不变量。
- `/counter [当前假设]`：派只读 `counter` 反向规划师提交可证伪反例与负对照方案。
- `/blindspot`：查看含 `recheck_required`、`blocked_by_capability`、`contradictory_facts`、`unverified_finding` 的全量零 Token 盲点审计。
