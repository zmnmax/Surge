# Surge

自用的 Surge 模块与脚本。

## 模块

### 街猫签到

街猫 App 每日自动签到领爱心币，一个模块搞定，参数在模块设置里改：

- **开启获取Token**（默认 true）：打开街猫 App 自动保存 ticket/token，收到「Token 已保存」后可改 false，签到照常；提示登录失效时改回 true 重新抓。
- **签到时间**（默认 `10 8 * * *`）：五段 Cron，如 `30 7 * * *` 是每天 07:30。
- **开启看广告赚币**（默认 true）：签到后自动做看广告赚币任务。首次需在 App「赚币集市」里真看完一条广告，让脚本抓到广告完成接口，之后每天自动完成。
- **广告次数**（默认 12）：每天自动条数，1–12。

安装：在 Surge「模块 → 安装新模块」粘贴

```
https://raw.githubusercontent.com/zmnmax/Surge/main/jiemao/jiemao-checkin.sgmodule
```

使用前需开启 Surge 的脚本、重写与 MITM，并安装信任 Surge CA 证书。启用后打开街猫 App 随便点几下抓 Token；也可以在 Surge 脚本列表长按「街猫每日签到」手动运行测试。

凭据（ticket/token）只保存在手机 Surge 本地，只发送给街猫自己的域名 `miaowa.hellobike.com`，不上传任何服务器。

签到接口参考社区青龙脚本 [msls17/mls](https://github.com/msls17/mls) 的 `jm.sh`。
