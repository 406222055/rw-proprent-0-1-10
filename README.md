# rw-proprent 影视道具租赁与损耗赔付系统

这是一个最小闭环全栈 Web 应用，用于影视剧组道具租赁管理。当前版本覆盖道具入库、可租库存、新建租赁单、租出占用库存、归还验损、按损耗程度计算赔付、赔付款记录和经营看板。

## 目录结构

```text
rw-proprent/
  backend/
    data.json      本地 JSON 数据
    schema.sql     数据库建表与初始化脚本
    server.js      Node.js API 与静态文件服务
    package.json   后端启动脚本
  frontend/
    index.html     页面结构
    styles.css     页面样式
    app.js         前端交互与接口调用
    package.json   前端启动脚本
```

## 启动方式

```bash
cd D:\project\rw-proprent
node backend/server.js
```

启动后访问：

```text
http://localhost:4321
```

也可以指定端口：

```bash
$env:PORT=4500; node backend/server.js
```

## 主要功能

- 总览：查看道具种类、可租库存、租借中订单和待收赔付。
- 道具库：新增道具，维护编号、分类、替换价、日租金、押金、库存和成色备注。
- 租赁单：选择可租道具与数量，填写剧组、联系人、场景和租期后生成订单。
- 库存占用：租赁单创建后自动扣减可租库存，库存不足时拒绝下单。
- 归还赔付：按每个道具记录损耗程度和归还备注，系统按替换价比例计算赔付，并且不超过该项押金。
- 数据持久化：所有业务数据写入 `backend/data.json`，重启服务后仍保留。

## 注意事项

- 当前版本不依赖外部数据库，`schema.sql` 用于后续接入 SQLite、MySQL 或 PostgreSQL 时建表参考。
- 这是单机示例系统，没有登录、权限和多人并发锁；正式使用前需要接入真实数据库、账号权限和审计记录。
- 如果要恢复初始数据，可以备份后重置 `backend/data.json`。
