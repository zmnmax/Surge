// 顺丰速运签到（Loon）
// 1. 获取凭证：打开顺丰 App 进「我的 → 会员/积分」时，保存 universalSign 请求
//    （含 App 登录 token），只存手机本地，可关。
// 2. 每日签到：重放该请求换新 session，双通道签到（签到 + 礼包）+ 积分任务，
//    需真实寄件/下单/消耗积分的任务默认跳过。
// 凭证只保存在 Loon 本地 persistentStore，只发送给 sf-express.com 域名。
// v1.4.18：清理旧排查代码，说明改 App 入口。

const STORE_KEY = "shunfeng_checkin_credential";
const APP_KEY = "shunfeng_checkin_app_request";
const MCS_HOST = "https://mcs-mimp-web.sf-express.com";
const DEVICE_ID = "4fb7848b-4464-b178";
const WX_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49 NetType/WIFI Language/zh_CN miniProgram/wxd4185d00bf7e08ac";

// Loon 插件参数以对象传入：$argument = { doTasks: true, tryAll: false }
// 抓取脚本由请求触发（有 $request），定时/手动签到没有 $request。
const ARGS = (typeof $argument !== "undefined" && $argument && typeof $argument === "object") ? $argument : {};
const MODE = (typeof $request !== "undefined" && $request && $request.url) ? "capture" : "cron";
const OPT = {
  doTasks: ARGS.doTasks !== false,
  tryAll: ARGS.tryAll === true,
};

// 已知需真实业务行为/消耗积分的任务，默认跳过
const TASK_BLOCKLIST = {
  B0C30EA64EFB4828B6CD7BB6F002E6E5: "需真实发起 AI 寄件下单",
  D66A32227E964E959D19E52004A753F3: "需真实领取生活特权",
  D95612AEF0D44FEEBE7157017BDBCB1A: "需真实寄国际件",
  "1ED31ACAC5C24A1DAC8660D57701A146": "需真实用模板下单",
  "7A9A0EF217074583935DDB3D84C0DF97": "需真实设置顺丰ID",
  "5645921EFDAD48DE94950DD5DA6C6231": "需真实新增收件偏好",
  "90D8EC03765A422ABC99F01067479485": "需消耗 50 积分参与活动",
  A431239561DC456289C3E7C1F421DA12: "需消耗 260 积分参与活动",
};

function log(msg) {
  console.log("[顺丰签到] " + msg);
}

function notify(title, body) {
  log(title + "：" + body.replace(/\n/g, "；"));
  $notification.post(title, "", body);
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function post(url, headers, body) {
  return new Promise(function (resolve) {
    $httpClient.post({ url: url, headers: headers, body: JSON.stringify(body || {}), timeout: 15000, "auto-cookie": false }, function (error, response, data) {
      let json = null;
      try { json = JSON.parse(data || ""); } catch (e) {}
      resolve({ error: error, status: response && response.status, json: json });
    });
  });
}

function get(url, headers) {
  return new Promise(function (resolve) {
    $httpClient.get({ url: url, headers: headers, timeout: 15000, "auto-cookie": false }, function (error, response, data) {
      let json = null;
      try { json = JSON.parse(data || ""); } catch (e) {}
      resolve({ error: error, status: response && response.status, json: json });
    });
  });
}

// ---------- 抓取凭证 ----------
function capture() {
  try {
    const headers = $request.headers || {};
    const lower = {};
    Object.keys(headers).forEach(function (k) { lower[k.toLowerCase()] = headers[k]; });
    const reqUrl = $request.url || "";
    if (!/universalSign/.test(reqUrl)) return;
    const b = JSON.parse($request.body || "{}");
    if (!b || b.name !== "mcs-mimp-web.sf-express.com" || !lower["token"]) {
      log("universalSign 非会员页或无 token，跳过");
      return;
    }
    const hdrs = {};
    Object.keys(headers).forEach(function (k) {
      const lk = k.toLowerCase();
      if (["cookie", "content-length", "host", "connection", "accept-encoding"].indexOf(lk) === -1) hdrs[lk] = headers[k];
    });
    const oldApp = JSON.parse($persistentStore.read(APP_KEY) || "null");
    $persistentStore.write(JSON.stringify({ url: reqUrl, headers: hdrs, body: $request.body }), APP_KEY);
    log("App 登录请求已保存");
    if (!oldApp || !oldApp.headers || oldApp.headers.token !== hdrs.token) {
      notify("顺丰获取凭证", "App 登录凭证已保存，签到时自动换新。");
    }
  } catch (e) { log("抓取异常：" + (e && e.message ? e.message : e)); }
}

function mcsHeaders(cred) {
  let cookie = "sessionId=" + (cred.sessionId || cred.JSESSIONID || "") + "; JSESSIONID=" + (cred.JSESSIONID || cred.sessionId || "");
  if (cred._login_user_id_) cookie += "; _login_user_id_=" + cred._login_user_id_;
  if (cred._login_mobile_) cookie += "; _login_mobile_=" + cred._login_mobile_;
  return {
    "User-Agent": WX_UA,
    Accept: "application/json, text/plain, */*",
    "Content-Type": "application/json",
    syscode: "MCS-MIMP-CORE",
    timestamp: String(Date.now()),
    signature: "",
    channel: "mypoint",
    platform: "MINI_PROGRAM",
    Origin: MCS_HOST,
    Referer: MCS_HOST + "/up-member/newPoints",
    Cookie: cookie,
  };
}

function mcsPost(cred, service, action, body) {
  return post(MCS_HOST + "/mcs-mimp/commonPost/~" + service + "~" + action, mcsHeaders(cred), body);
}

function isExpired(r) {
  return r.json && String(r.json.errorCode) === "100111";
}

function errText(r) {
  const j = r.json || {};
  if (j.errorCode || j.errorMessage) return ((j.errorCode || "") + " " + (j.errorMessage || j.msg || "")).trim();
  return String(r.error || ("HTTP " + r.status));
}

async function taskList(cred) {
  const seen = {};
  const tasks = [];
  let totalPoint = null;
  let lastErr = "";
  for (const ct of ["1", "2", "3", "4"]) {
    const r = await mcsPost(cred, "memberNonactivity~integralTaskStrategyService", "queryPointTaskAndSignFromES", {
      channelType: ct,
      deviceId: cred.deviceid || DEVICE_ID,
    });
    if (isExpired(r)) return { expired: true, tasks: [] };
    const j = r.json || {};
    if (!(j.success && j.obj)) { lastErr = errText(r); continue; }
    if (totalPoint == null && j.obj.totalPoint != null) totalPoint = j.obj.totalPoint;
    (j.obj.taskTitleLevels || []).forEach(function (t) {
      if (!t.taskCode || seen[t.taskCode]) return;
      seen[t.taskCode] = true;
      tasks.push(t);
    });
  }
  if (!tasks.length) return { ok: false, reason: lastErr || "任务列表为空", tasks: [] };
  return { ok: true, totalPoint: totalPoint, tasks: tasks };
}

async function runTasks(cred, lines) {
  const tl = await taskList(cred);
  if (tl.expired) return { expired: true };
  if (!tl.ok) { lines.push("任务列表获取失败：" + tl.reason); return {}; }

  const todo = tl.tasks.filter(function (t) { return t.taskCode && t.status !== 3; });
  let doneCount = 0, donePoints = 0, skip = 0, needReal = 0;

  for (const t of todo) {
    const name = t.title || t.description || t.taskCode;
    if (!OPT.tryAll && TASK_BLOCKLIST[t.taskCode]) { skip++; continue; }

    await post(MCS_HOST + "/mcs-mimp/commonRoutePost/memberEs/taskRecord/finishTask", mcsHeaders(cred), { taskCode: t.taskCode });
    await sleep(400);
    const r = await mcsPost(cred, "memberNonactivity~integralTaskStrategyService", "fetchIntegral", {
      strategyId: t.strategyId,
      taskId: t.taskId,
      taskCode: t.taskCode,
      deviceId: cred.deviceid || DEVICE_ID,
    });
    if (isExpired(r)) return { expired: true };
    const j = r.json || {};
    const code = String(j.errorCode || "");
    if (j.success === true && j.obj && j.obj.point) {
      doneCount++;
      donePoints += j.obj.point;
      log("任务「" + name + "」+" + j.obj.point + " 分");
    } else if (code === "600006" || /任务未完成/.test(j.errorMessage || "")) {
      needReal++;
    }
    await sleep(400);
  }

  const parts = [];
  if (doneCount) parts.push("积分任务完成 " + doneCount + " 个，共 +" + donePoints + " 分");
  else parts.push("积分任务无可自动完成项");
  if (needReal) parts.push(needReal + " 个需真实寄件/下单");
  if (skip) parts.push("跳过 " + skip + " 个");
  lines.push(parts.join("，"));
  return {};
}

async function queryPoint(cred) {
  const r = await mcsPost(cred, "memberNonactivity~integralTaskStrategyService", "queryPointTaskAndSignFromES", { channelType: "1" });
  const tp = r.json && r.json.obj && r.json.obj.totalPoint;
  if (typeof tp === "number" && isFinite(tp)) return tp;
  if (typeof tp === "string" && /^\d+$/.test(tp.trim())) return Number(tp.trim());
  return null;
}

function refreshSession(cred, url) {
  return new Promise(function (resolve) {
    if (!url) return resolve(false);
    $httpClient.get({ url: url, headers: { "User-Agent": WX_UA }, timeout: 15000, "auto-redirect": false, "auto-cookie": false }, function (error, response) {
      if (error || !response) return resolve(false);
      const sc = (response.headers && (response.headers["Set-Cookie"] || response.headers["set-cookie"])) || "";
      const scNames = String(Array.isArray(sc) ? sc.join(", ") : sc).split(/,(?=[^;]+?=)/).map(function (p) { const i = p.indexOf("="); return i > 0 ? p.slice(0, i).trim() : ""; }).filter(Boolean);
      log("换新响应状态：" + response.status + "，Set-Cookie：" + (scNames.join(",") || "无"));
      let got = false;
      String(Array.isArray(sc) ? sc.join(", ") : sc).split(/,(?=[^;]+?=)/).forEach(function (part) {
        const m = part.match(/(sessionId|JSESSIONID|_login_mobile_|_login_user_id_)=([^;]+)/);
        if (m && m[2]) { cred[m[1]] = m[2].trim(); got = true; }
      });
      if (got) {
        cred._refreshedAt = Date.now();
        log("已用登录链接换新 session");
      }
      resolve(got);
    });
  });
}



// 重放 App universalSign 请求拿 sign，再拼 activityRedirect 换 session
function replayAppRequest() {
  return new Promise(function (resolve) {
    let app = null;
    try { app = JSON.parse($persistentStore.read(APP_KEY) || "null"); } catch (e) {}
    if (!app || !app.url || !app.headers) { log("App 登录请求：无"); return resolve(""); }
    log("App 登录请求：有，重放换 sign");
    $httpClient.post({ url: app.url, headers: app.headers, body: app.body, "auto-cookie": false }, function (error, response, data) {
      if (error || !response) { log("App 重放失败：" + (error || "无响应")); return resolve(""); }
      let sign = "";
      try { const j = JSON.parse(data || "{}"); sign = (j.success && j.obj && j.obj.sign) || ""; } catch (e) {}
      log("App 重放响应状态：" + response.status + "，sign：" + (sign ? "有" : "无"));
      if (!sign) return resolve("");
      const biz = JSON.stringify({ path: "/up-member/newHome", supportShare: "YES", from: "autoappmy" });
      resolve("https://mcs-mimp-web.sf-express.com/mcs-mimp/share/app/activityRedirect?sign=" + encodeURIComponent(sign) + "&source=SFAPP&bizCode=" + encodeURIComponent(biz));
    });
  });
}

async function main() {
  log("每日签到开始");
  let cred = {};
  try { cred = JSON.parse($persistentStore.read(STORE_KEY) || "{}"); } catch (e) {}
  // 长效链接单独存键；兼容 v1.4.5/1.4.6 的候选键，读到就迁移过来
  if (!$persistentStore.read(APP_KEY) && !cred.sessionId && !cred.JSESSIONID) {
    notify("顺丰签到失败", "还没抓到凭证：进顺丰 App「我的 → 会员/积分」停几秒再试。");
    $done();
    return;
  }

  const lines = [];
  try {
    const probeLogin = async function () {
      let p = await post(MCS_HOST + "/mcs-mimp/ifLogin", mcsHeaders(cred), {});
      if (p.error) { await sleep(5000); p = await post(MCS_HOST + "/mcs-mimp/ifLogin", mcsHeaders(cred), {}); }
      return p;
    };
    const loginOk = function (p) {
      return !!(p && !p.error && p.json && p.json.success && p.json.obj && p.json.obj.loginStatus === 1);
    };

    // 每次直接现要链接换新 session，不依赖旧 session；换新失败再回退旧 session 兜底
    let probe = null;
    let refreshed = false;
    const appLink = await replayAppRequest();
    if (appLink) refreshed = await refreshSession(cred, appLink);
    if (refreshed) $persistentStore.write(JSON.stringify(cred), STORE_KEY);
    if (cred.sessionId || cred.JSESSIONID) probe = await probeLogin();
    if (probe && probe.error) {
      notify("顺丰签到失败", "网络失败（" + probe.error + "），稍后手动运行重试。");
      $done();
      return;
    }
    if (!loginOk(probe)) {
      notify("顺丰签到失败", "凭证已失效：进顺丰 App「我的 → 会员/积分」重新抓一次。");
      $done();
      return;
    }


    // 签到通道一
    const st = await mcsPost(cred, "memberNonactivity~integralSignV2Service", "getTodaySign", {});
    const stObj = (st.json && st.json.obj) || {};
    if (stObj.signed === true) {
      lines.push("今日已签到（连续 " + (stObj.dayCount || 0) + " 天）");
    } else {
      const r = await mcsPost(cred, "memberNonactivity~integralSignV2Service", "sign", {});
      const j = r.json || {};
      if (j.errorCode === "3400002" || /已签到/.test(j.errorMessage || "")) {
        lines.push("今日已签到");
      } else if (j.success) {
        const o = j.obj || {};
        const award = o.award || {};
        const name = award.giftBagName || ((award.productDTOList || [])[0] || {}).productName || "";
        lines.push("签到成功" + (name ? "：" + name : "") + "（连续 " + (o.dayCount || 0) + " 天）");
      } else {
        lines.push("签到失败：" + errText(r));
      }
    }

    // 签到通道二：礼包
    await sleep(500);
    const as = await mcsPost(cred, "memberNonactivity~integralTaskSignPlusService", "automaticSignFetchPackage", {
      comeFrom: "vioin",
      channelFrom: "WEIXIN",
    });
    const asObj = (as.json && as.json.obj) || {};
    if (as.json && as.json.success === true && asObj.hasFinishSign !== 1) {
      const names = (asObj.integralTaskSignPackageVOList || []).map(function (p) { return p.packetName; }).filter(Boolean);
      if (names.length) lines.push("签到礼包：" + names.join("、"));
    }

    // 积分任务
    if (OPT.doTasks) {
      const res = await runTasks(cred, lines);
      if (res.expired) lines.push("任务执行中凭证失效，请重新抓取");
    }

    const point = await queryPoint(cred);
    if (point != null) lines.push("当前积分 " + point);

    notify("顺丰签到", lines.join("\n"));
  } catch (e) {
    notify("顺丰签到失败", "脚本异常：" + (e && e.message ? e.message : e));
  }
  $done();
}

if (MODE === "capture") {
  capture();
  $done();
} else {
  main();
}
