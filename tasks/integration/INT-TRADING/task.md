# INT-TRADING · 模拟行情与账本恢复一致性

题目版本：0.2.0；赛道：原仓库模块集成。

## 来源与边界

`starter/packages` 是 dsh-trading 固定版本源码的模块子集（真实的 TasksLedger、tasks-protocol、tasks-schedule 与 TtlCache），保留原始路径、接口、注释和许可证（PolyForm Noncommercial 1.0.0，见 `starter/LICENSE`）。用合成报价驱动任务动作，验证缓存过期、动作协议、真实磁盘账本和重启恢复的一致性；不包含券商接入或真实交易。无第三方运行时包。

## 故障现象

磁盘写入失败（例如 rename 失败）之后，界面上出现了实际没有保存的任务；用户重试同一个请求后，同一个任务出现了两条。

## 可修改范围

可以修改 `starter/packages/client-ui-trading/src/tasks/` 下的源文件，保留原类的公共 API。不得修改其它源模块、公开检查或许可证。

## 行为契约

- 任意一次写盘失败时：内存快照、revision、已登记的幂等请求键与订阅通知都不得变化，磁盘上的旧文件保持原样。
- 同一请求重试成功后只存在一条任务；新实例打开同一账本也只能看到这一条。
- 保留原有行为：同一请求键配不同载荷时拒绝且不覆盖；协议拒绝未知字段；账本目录锁保证单写者；调度计算不变；重启时取消尚未创建会话的执行，保留已经绑定会话的在途执行；执行历史与请求缓存有界。

## 运行公开检查

```text
node --test --test-isolation=process --test-reporter=tap "public-tests/**/*.test.mjs"
```

Node.js 24.14.1 标准库。
