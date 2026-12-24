// 街猫每日签到（Surge）
// 原理：打开街猫 App 时，从 miaowa.hellobike.com 的明文请求里保存 ticket/token；
// 每天定时用保存的凭据调用 pet.user.app.my.signIn 签到。
// 凭据只保存在 Surge 本地 persistentStore，只发送给 miaowa.hellobike.com。
// 接口参考社区青龙脚本 msls17/mls 的 jm.sh（街猫 app v1.2）。

const STORE_KEY = "jiemao_checkin_credential";
const SIGN_URL = "https://miaowa.hellobike.com/api/pet.user.app.my.signIn";

function notify(title, body) {
  $notification.post(title, "", body);
}

function capture() {
  try {
    const body = $request.body || "";
    const data = JSON.parse(body);
    if (!data.ticket || !data.token) {
      $done({});
      return;
    }
    const credential = {
      ticket: data.ticket,
      token: data.token,
      version: data.version || "5.21.3",
      mobileVersion: data.mobileVersion || "2.0.5",
      mobileModel: data.mobileModel || "iPhone",
      mobileSystem: data.mobileSystem || "",
      systemPlatform: data.systemPlatform || "iOS",
    };
    const old = $persistentStore.read(STORE_KEY);
    const next = JSON.stringify(credential);
    if (old !== next) {
      $persistentStore.write(next, STORE_KEY);
      notify("街猫签到", "凭据已保存，明早 8:10 自动签到。也可以在 Surge 脚本列表里长按手动运行一次测试。");
    }
  } catch (e) {
    // 加密请求体不是 JSON，直接放行
  }
  $done({});
}

function signIn() {
  const raw = $persistentStore.read(STORE_KEY);
  if (!raw) {
    notify("街猫签到失败", "还没抓到凭据：先打开街猫 App 随便点几下，收到“凭据已保存”通知后再试。");
    $done();
    return;
  }
  let c;
  try {
    c = JSON.parse(raw);
  } catch (e) {
    notify("街猫签到失败", "保存的凭据损坏，请重新打开街猫 App 抓取。");
    $done();
    return;
  }
  const payload = {
    action: "pet.user.app.my.signIn",
    version: c.version || "5.21.3",
    appName: "AppPetStray",
    from: "pet",
    appScene: 2000,
    appTraceId: "",
    systemCode: "Mi4",
    supportFunctions: [],
    latitude: 0,
    longitude: 0,
    mobileVersion: c.mobileVersion || "2.0.5",
    mobileModel: c.mobileModel || "iPhone",
    mobileSystem: c.mobileSystem || "",
    systemPlatform: c.systemPlatform || "iOS",
    ticket: c.ticket,
    token: c.token,
    type: 4,
  };
  $httpClient.post(
    {
      url: SIGN_URL,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      timeout: 20,
    },
    function (error, response, data) {
      if (error) {
        notify("街猫签到失败", "网络错误：" + error);
        $done();
        return;
      }
      let result = null;
      try {
        result = JSON.parse(data);
      } catch (e) {}
      const coin = result && result.data ? result.data.coinNum : null;
      if (coin !== null && coin !== undefined) {
        notify("街猫签到成功", "获得 " + coin + " 爱心币");
      } else {
        const msg = (result && (result.msg || result.message)) || ("HTTP " + (response ? response.status : "?"));
        notify("街猫签到未成功", msg + "。如果提示登录失效，打开街猫 App 重新抓取凭据。");
      }
      $done();
    }
  );
}

if (typeof $request !== "undefined" && $request && $request.url) {
  capture();
} else {
  signIn();
}
