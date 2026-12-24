// 街猫签到（Surge）v2
// 一个模块三件事，参数在模块设置里改：
// 1. 获取 Token：打开街猫 App 时从 miaowa.hellobike.com 明文请求保存 ticket/token，可关。
// 2. 每日签到：按自填 Cron 时间调用 pet.user.app.my.signIn。
// 3. 看广告赚币：实测为穿山甲服务器回调哈啰服务器发币（任务 taskId=25，进度服务器记），
//    手机端没有完成/领奖请求可重放，无法自动；开关默认关，打开只会在签到通知里提醒手动看。
//    若将来 App 改成手机端领奖，抓取逻辑仍保留。
// 凭据只保存在 Surge 本地 persistentStore，只发送给 miaowa.hellobike.com。
// 签到接口参考社区青龙脚本 msls17/mls 的 jm.sh。

const STORE_KEY = "jiemao_checkin_credential";
const AD_TEMPLATE_KEY = "jiemao_ad_template";
const SEEN_ACTIONS_KEY = "jiemao_seen_task_actions";
const SIGN_URL = "https://miaowa.hellobike.com/api/pet.user.app.my.signIn";

// argument 形如 "cron|true|true|12" / "capture|true|true|12"
const ARGS = (typeof $argument !== "undefined" && $argument ? String($argument) : "").split("|");
const MODE = ARGS[0] || "";
const OPT = {
  captureToken: ARGS[1] !== "false",
  adTask: ARGS[2] !== "false",
  adCount: Math.min(12, Math.max(1, parseInt(ARGS[3], 10) || 12)),
};

function notify(title, body) {
  $notification.post(title, "", body);
}

function isAdClaimAction(action) {
  return /(ad|advert)/i.test(action) && /(complete|finish|reward|claim|callback|done|watch)/i.test(action);
}

function capture() {
  try {
    const data = JSON.parse($request.body || "");
    const action = data.action || "";

    // 任务类接口探针：新出现的 action 通知一次，方便定位广告接口
    // 按段匹配，避免 facade 里的 "ad" 误报
    const isTaskAction = action.split(".").some(function (seg) { return /(task|ad|coin|reward)/i.test(seg) && seg !== "facade"; });
    if (action && isTaskAction && action !== "pet.user.app.my.signIn") {
      if (OPT.adTask && isAdClaimAction(action)) {
        const old = $persistentStore.read(AD_TEMPLATE_KEY);
        const next = JSON.stringify({ url: $request.url, body: data });
        if (old !== next) {
          $persistentStore.write(next, AD_TEMPLATE_KEY);
          notify("街猫看广告赚币", "已抓到广告完成接口（" + action + "），以后每天签到后自动完成 " + OPT.adCount + " 条。");
        }
      }
    }

    if (!OPT.captureToken) { $done({}); return; }
    if (!data.ticket || !data.token) { $done({}); return; }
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
      notify("街猫获取Token", "Token 已保存。可以把模块参数「开启获取Token」改成 false，签到照常。");
    }
  } catch (e) {
    // 加密请求体不是 JSON，直接放行
  }
  $done({});
}

function postJSON(url, payload, cb) {
  $httpClient.post(
    { url: url, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), timeout: 20 },
    function (error, response, data) {
      let result = null;
      try { result = JSON.parse(data); } catch (e) {}
      cb(error, response, result);
    }
  );
}

function runAdTask(credential, done) {
  if (!OPT.adTask) { done(""); return; }
  const raw = $persistentStore.read(AD_TEMPLATE_KEY);
  if (!raw) {
    done("看广告赚币是服务器回调发币，手机端无接口可自动完成，需在 App 里手动看；不想看这条提醒就把「开启看广告赚币」改 false。");
    return;
  }
  let tpl;
  try { tpl = JSON.parse(raw); } catch (e) { done("看广告接口记录损坏，请真看一条广告重新抓。"); return; }

  let finished = 0, coins = 0, lastMsg = "";
  function step(i) {
    if (i >= OPT.adCount) {
      done("看广告赚币完成 " + finished + "/" + OPT.adCount + " 条" + (coins ? "，获得 " + coins + " 爱心币" : "") + (lastMsg ? "（" + lastMsg + "）" : ""));
      return;
    }
    const body = JSON.parse(JSON.stringify(tpl.body));
    if (body.ticket) body.ticket = credential.ticket;
    if (body.token) body.token = credential.token;
    postJSON(tpl.url, body, function (error, response, result) {
      if (!error && result && (result.code === 0 || result.code === "0" || (result.data && result.data.coinNum !== undefined))) {
        finished++;
        if (result.data && result.data.coinNum) coins += Number(result.data.coinNum) || 0;
      } else {
        lastMsg = error || (result && (result.msg || result.message)) || ("HTTP " + (response ? response.status : "?"));
        // 连续失败大概率是接口带一次性参数或今日已达上限，停下来别刷
        if (finished === 0 && i >= 1) {
          done("看广告赚币未成功：" + lastMsg + "。可能接口带一次性参数或今日已达上限，真看一条广告重新抓后再试。");
          return;
        }
      }
      setTimeout(function () { step(i + 1); }, 2000);
    });
  }
  step(0);
}

function signIn() {
  const raw = $persistentStore.read(STORE_KEY);
  if (!raw) {
    notify("街猫签到失败", "还没抓到 Token：模块参数「开启获取Token」保持 true，打开街猫 App 点几下，收到「Token 已保存」后再试。");
    $done();
    return;
  }
  let c;
  try { c = JSON.parse(raw); } catch (e) {
    notify("街猫签到失败", "保存的 Token 损坏，请把「开启获取Token」改回 true 重新打开街猫 App 抓取。");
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
  postJSON(SIGN_URL, payload, function (error, response, result) {
    let head;
    if (error) {
      head = "签到网络错误：" + error;
    } else {
      const coin = result && result.data ? result.data.coinNum : null;
      if (coin !== null && coin !== undefined) {
        head = "签到成功，获得 " + coin + " 爱心币";
      } else {
        const msg = (result && (result.msg || result.message)) || ("HTTP " + (response ? response.status : "?"));
        head = "签到未成功：" + msg + "（提示登录失效就把「开启获取Token」改 true 重新抓）";
      }
    }
    runAdTask(c, function (adMsg) {
      notify("街猫签到", adMsg ? head + "\n" + adMsg : head);
      $done();
    });
  });
}

if (MODE === "capture" || (typeof $request !== "undefined" && $request && $request.url)) {
  capture();
} else {
  signIn();
}
