# Surge

自用的 Surge 模块与脚本。

## 模块

### 街猫签到

街猫 App 每日自动签到领爱心币，一个模块搞定，参数在模块设置里改：

- **开启获取Token**（默认「街猫」）：打开街猫 App 自动保存 ticket/token，收到「Token 已保存」后可改 `#` 关掉抓取脚本，签到照常；提示登录失效时改回「街猫」重新抓。
- **签到时间**（默认 `10 8 * * *`）：五段 Cron，如 `30 7 * * *` 是每天 07:30。
- **开启看广告赚币**（默认 false）：实测广告币由广告服务器回调哈啰服务器直接发（任务 taskId=25，进度服务器记），手机端没有完成/领奖接口，无法自动，只能手动看；打开此开关只会在签到通知里附带提醒。
- **广告次数**：预留参数，当前不生效。
- **超时时间**（默认 60）：签到脚本最长运行秒数。

安装：在 Surge「模块 → 安装新模块」粘贴

```
https://raw.githubusercontent.com/zmnmax/Surge/main/jiemao/jiemao-checkin.sgmodule
```

使用前需开启 Surge 的脚本、重写与 MITM，并安装信任 Surge CA 证书。启用后打开街猫 App 随便点几下抓 Token；也可以在 Surge 脚本列表长按「街猫每日签到」手动运行测试。

凭据（ticket/token）只保存在手机 Surge 本地，只发送给街猫自己的域名 `miaowa.hellobike.com`，不上传任何服务器。

签到接口参考社区青龙脚本 [msls17/mls](https://github.com/msls17/mls) 的 `jm.sh`。
