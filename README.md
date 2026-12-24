# Surge

自用的 Surge 模块与脚本。

## 模块

### 街猫签到 + 街猫获取Token

街猫 App 每日自动签到领爱心币，拆成两个模块：

- **街猫签到**：每天 8:10 定时签到，一直开着。
- **街猫获取Token**：抓取并保存 ticket/token，只在需要时开，抓完就关，平时不解密街猫流量。

安装：在 Surge「模块 → 安装新模块」分别粘贴两个链接并启用

```
https://raw.githubusercontent.com/zmnmax/Surge/main/jiemao/jiemao-checkin.sgmodule
https://raw.githubusercontent.com/zmnmax/Surge/main/jiemao/jiemao-get-token.sgmodule
```

使用方法：

1. 先开启 Surge 的脚本、重写与 MITM，并安装信任 Surge CA 证书。
2. 启用「街猫获取Token」，打开街猫 App 随便点几下，收到「Token 已保存」通知即抓取成功。
3. 关掉「街猫获取Token」，只留「街猫签到」每天 8:10 自动签到；也可以在 Surge 脚本列表长按「街猫每日签到」手动运行测试。
4. 以后签到提示登录失效时，再打开「街猫获取Token」进一次 App 重新抓，抓完关掉。

凭据（ticket/token）只保存在手机 Surge 本地，只发送给街猫自己的域名 `miaowa.hellobike.com`，不上传任何服务器。

接口参考社区青龙脚本 [msls17/mls](https://github.com/msls17/mls) 的 `jm.sh`。
