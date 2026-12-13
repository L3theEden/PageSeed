# 页面接入检查单

## 先看页面怎样工作

用独立测试身份和获准来源。配置 `baseUrl`、`timeZone`，需要跨源时逐项列出 `allowedOrigins`。全局和环境 `blockedOrigins` 优先。先 `doctor`，再按系统约定使用托管登录或附着。用 `probe` 对已打开页面采集结构，可以对比授权人员手动操作前后的快照。跨域 iframe 只标记跳过。

记录路由、真实记录与角色、只读判据、编辑锁、失焦保存、即时上传、通知与提交条件。只有适配层确认的查询才可用于只读验收。HTTP 方法本身不构成证据。

## Level 1 选路与补空

以下两个 JSON 示例可分别作为页面模块的可选成员。第一个匹配 Hash 页面，`tab` 要完全一致，`view` 允许指定前缀且排除完整值。比较区分大小写，按 URL 规则解码。Hash 内层有键时取内层，显式空值也生效。内层缺键才回退到外层。同层同键出现不同值时不命中。

```json
{
  "urlPatterns": ["/portal/#/requests/*"],
  "urlQuery": {
    "tab": "detail",
    "view": { "startsWith": "team-", "except": ["team-summary"] }
  }
}
```

另一个模块可用精确的 `view` 选择汇总页。验证缺参、歧义、点错页、换记录和禁止来源均无编辑。`assertReady` 核对唯一表单、角色、对象和状态。URL 不足以识别对象时，实现只读的 `readIdentity`，返回稳定、非空的对象及会话标识。别把它输出到日志。

```json
{
  "contextFields": ["requestKey"],
  "detailContextFields": { "lines": ["warehouse", "sku"] },
  "fillEffects": {
    "region": ["city"],
    "city": ["pickupPoint"],
    "method": ["details.lines"],
    "lines.kind": ["lines.attachment"]
  }
}
```

`requestKey` 只核对对象。`lines` 先按 `line_no` 定位，再按库位与物料联合核对。核实 A/001 已有附件、B/001 类别为空时，补空仅更新 B 行。两行交换、缺列或复合标识重复均须在首笔写入前失败。末级配送点已有值时，地区和城市都应受保护。联动映射只声明已观察到的影响。

`fill` 接受稀疏字段和单行输入，跳过未提供的值和定位列，不清除别的行。新行仅按已证明的插入规则创建。用 `unique`、`textValue` 等原语，在写前上报 `started`、控件读回一致后上报 `verified`，具名明细带 `detail`、`lineNo` 和 `field`。高亮用 `fieldLocator`，可见错误用 `readValidationErrors`。

## Level 2 采值与适用性

1. 查数据来源，区分缺键、`null`、停用和版本不支持。
2. 查角色和条件。只有明确规则排除时才可跳过，折叠或隐藏先列为待核实。
3. 查渲染时机和容器。确认控件唯一、可见、可读。适用字段缺失时按字段和阶段停止。
4. 查读回类型，保留零、布尔假和文本前导零。参照 [动态字段示例](../../../../tests/support/conditional-field.ts)。
5. `assertReady(page, 'capture')` 和 `readValues` 都只读。需要编辑、取锁、切页或上传才能读时中止。敏感字段显式标注 `sensitive: true`，核对遗漏位置、业务行号和原工作簿字节。

## Level 3 提交与读回

按[接入指南](../../../../docs/internal-adapter.md)实现托管导航和 Seed。离线预检不可取占用。新建前先核对身份和查重，首次写入前固定意图。由独立来源返回实际编号和验收证据。默认脚手架没有提交动作。仅当步骤退出码为零、结果为 `created` 且符合下游的独立验收要求时，才可传递本次真实编号。
