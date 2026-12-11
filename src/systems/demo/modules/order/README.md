# 订单申请 `order`

打开 `/order/new` 使用 `data/demo/order.xlsx`。`items.line_no` 对应可见的明细编号。已有同行就局部填写，尚未出现的编号通过 Add item 弹窗添加。其余明细保留。优先级使用 `NORMAL`、`URGENT` 或工作簿说明中的中文别名。

Seed 需要申请编号、优先级、日期和至少一行有效的物料与数量。通过订单表单提交，按关联号和订单 ID 读回，核对服务端存储的明细与 `REQUESTED` 状态。说明字段按敏感配置处理。
