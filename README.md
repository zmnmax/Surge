# Surge

自用的 Surge 模块与脚本。

## 模块

### 街猫签到

街猫 App 每日自动签到领爱心币：打开 App 时自动保存凭据，每天 8:10 定时签到。

安装：在 Surge「模块 → 安装新模块」粘贴

```
https://raw.githubusercontent.com/zmnmax/Surge/main/jiemao/jiemao-checkin.sgmodule
```

使用前需开启 Surge 的脚本、重写与 MITM，并安装信任 Surge CA 证书。启用模块后打开街猫 App 随便点几下，收到「凭据已保存」通知即抓取成功；也可以在 Surge 脚本列表长按「街猫每日签到」手动运行测试。

凭据（ticket/token）只保存在手机 Surge 本地，只发送给街猫自己的域名 `miaowa.hellobike.com`，不上传任何服务器。

接口参考社区青龙脚本 [msls17/mls](https://github.com/msls17/mls) 的 `jm.sh`。
