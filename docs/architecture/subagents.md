# 子智能体在一次问答里协作

用户发一条消息，主智能体可以在这次回答中委派多个子任务，接收报告、回应监督问题，再给出最终答复。「会话检视」显示每项工作的进度。模型可能请求多次，聊天提问次数由真实用户输入决定。

## 一次提交八项任务

1. 主智能体调用 `subagent`，传入 `action: "spawn"` 和八个具名的 `tasks`。父会话的一个 Durable 事务登记全部八项。名称冲突、创建额度用尽等登记错误会回滚整批。
2. 假设八项都可运行，父会话后台并发为 4，检视会显示四项运行、四项排队。每释放一个名额，调度器按登记顺序选择第一个符合父级和角色并发限制的任务。调用方可以一次交齐八项。
3. 每个子会话的首次任务和后续输入都收到一个运行编号（reporter task ID）。收集结果时使用该次提交指向的准确回答条目。同一个子智能体连续收到两项工作时，两份回答可分别查询。
4. 本轮的 `spawn` 等待这一批的运行结果。失败、取消、超时分别保留结果；单份回传正文设有 64,000 字符安全上限，超出部分提示到检视查看完整记录。收到监督问题时会提前把请求 ID 交给主智能体，允许它用 `subagent_supervisor` 回复并继续收集未回传的同批任务（保留原批次 `turnId`，不再重复塞回已交付的完成报告）。主智能体随后汇总本轮结果。

父会话文档记录工作归属、批次清单和队列。每个后台子会话有一个长期持有它的 Durable 任务（anchor），每份输入有一个投递并收集回答的任务（reporter）。工具调用 ID 加批内下标标识一次登记，reporter ID 生成子会话提交键。恢复时重用原来的批次登记与提交，不会复活已被用户删除的子会话。[委派入口](../../electron/main/capabilities/subagents/extension.cjs) · [调度队列](../../electron/main/capabilities/subagents/queue.cjs) · [当轮收集](../../electron/main/capabilities/subagents/join.cjs)

## 报告如何进入历史

新报告和监督问题由宿主构造为有类型的数据，放在本轮 Durable 工具结果的 `details.messages` 里。模型读到相同结构的 JSON，程序化工具调用可读取声明了 schema 的结构化结果。宿主从登记记录填写子会话身份和编号。下面的编号仅作示例。

```json
{
  "parentId": "10",
  "messages": [{
    "kind": "studio.subagent-report", "version": 1, "trust": "untrusted",
    "childId": "21", "name": "review", "runId": "31", "status": "completed",
    "content": "审查了三个文件。"
  }]
}
```

监督问题使用 `studio.subagent-question` 和独立的 `requestId`。正文按子会话提供的材料处理，父模型可以核实后引用。由材料引出的写入、命令和外部操作另行取得用户授权。[消息类型与 schema](../../electron/main/capabilities/subagents/messages.cjs) · [授权规则](subagent-governance.md)

旧版本曾把报告作为普通输入提交给父会话，从而触发额外的回答。对于这部分历史，聊天投影按原始提交的专用请求键和关联条目 ID 识别宿主消息。用户手工输入同样的方括号文字仍是用户消息。底层原始提交可供核查。[聊天投影](../../electron/main/runtime/conversations.cjs) · [旧提交查询](../../electron/main/core/studio-db.cjs)

## 复核

```sh
node --require ./tests/electron/helpers/isolated-studio-data.cjs --test tests/integration/durable-subagent-loop.test.mjs
```

用例覆盖八项全部登记、峰值并发为四、一次真实提问中收集报告和监督回复，以及父会话等待期间关闭存储后重开。[集成用例](../../tests/integration/durable-subagent-loop.test.mjs) · [后台生命周期](subagent-lifecycle.md)
