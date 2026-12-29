# Surge / Loon 模块与插件

自用的 Surge 模块与 Loon 插件，按平台分目录存放：

```
Surge/   Surge 模块（.sgmodule）
Loon/    Loon 插件（.lpx）
```

## Surge

### 顺丰签到

顺丰 App 每日自动签到（双通道：签到 + 签到礼包）+ 积分任务，能自动做的任务全做，参数在模块设置里改：

- **开启获取凭证**（默认「顺丰」）：打开顺丰 App 进「我的 → 会员/积分」自动保存凭证，收到「App 登录凭证已保存」后可改 `#` 关掉抓取脚本，签到照常；提示凭证失效时改回「顺丰」重新抓。
- **签到时间**（默认 `10 8 * * *`）：五段 Cron，如 `30 7 * * *` 是每天 07:30。
- **做积分任务**（默认 true）：签到后把能自动完成的积分任务全做掉；需真实寄件、下单、消耗积分的任务默认跳过。
- **尝试全部任务**（默认 false）：打开则连需真实操作的任务也逐个尝试，服务端拒绝未真实完成的，不扣分。
- **超时时间**（默认 180）：脚本最长运行秒数。

安装：在 Surge「模块 → 安装新模块」粘贴

```
https://raw.githubusercontent.com/zmnmax/Surge/main/Surge/shunfeng/shunfeng-checkin.sgmodule
```

使用前需开启 Surge 的脚本、重写与 MITM，并安装信任 Surge CA 证书。启用后打开顺丰 App 进「我的 → 会员/积分」停几秒抓凭证；也可以在 Surge 脚本列表长按「顺丰每日签到」手动运行测试。

凭证只保存在手机 Surge 本地，只发送给顺丰自己的域名 `sf-express.com`，不上传任何服务器。

## Loon

### 顺丰签到

同上功能的 Loon 插件版，要求 Loon 3.5.1 (983) 或更新。参数在插件详情里改：「开启获取凭证」是开关（默认开，抓到后可关），签到时间、做积分任务、尝试全部任务、超时时间与 Surge 版一致。

安装：在 Loon「插件」页从 URL 添加

```
https://raw.githubusercontent.com/zmnmax/Surge/main/Loon/shunfeng/shunfeng-checkin.lpx
```

使用前需开启 Loon 的脚本与 MitM，并安装信任 Loon 证书。启用后打开顺丰 App 进「我的 → 会员/积分」停几秒抓凭证，收到「顺丰获取凭证」通知即可；也可以在 Loon 脚本列表手动运行「顺丰每日签到」测试。凭证与 Surge 版不互通，在 Loon 里需重新抓一次，只保存在手机 Loon 本地。

接口与任务策略参考社区青龙脚本 [yang7758258/ohhh_QL-Script](https://github.com/yang7758258/ohhh_QL-Script) 的 `sf_qinglong.js`（作者 Mist）。
