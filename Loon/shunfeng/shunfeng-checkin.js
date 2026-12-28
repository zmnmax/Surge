// 顺丰速运签到（Loon）
// 微信小程序「顺丰速运+」每日签到 + 积分任务：
// 1. 获取凭证：打开小程序进「我的 → 积分」时，从 mcs-mimp-web.sf-express.com 请求
//    保存 sessionId 等 Cookie，从 ucmp.sf-express.com 请求保存 suuid（查积分用），可关。
// 2. 每日签到：两条独立签到通道都走（integralSignV2Service/sign +
//    integralTaskSignPlusService/automaticSignFetchPackage 礼包）。
// 3. 积分任务：扫 channelType 1-4 全部任务，未完成的逐个 finishTask 上报 +
//    fetchIntegral 领分；需真实寄件/下单/消耗积分的任务默认跳过，
//    参数「尝试全部任务」打开则全部尝试（服务端会拒绝未真实完成的）。
// 接口与任务策略参考社区青龙脚本 yang7758258/ohhh_QL-Script 的 sf_qinglong.js（作者 Mist）。
// 凭证只保存在 Loon 本地 persistentStore，只发送给 sf-express.com 域名。
// 与 Surge 版 v1.4.15 逻辑一致：积分查询走新 session。

const STORE_KEY = "shunfeng_checkin_credential";
const LOGIN_URL_KEY = "shunfeng_checkin_login_url";
const CANDIDATE_URL_KEY = "shunfeng_checkin_candidate_url";
const ACTIVITY_URL_KEY = "shunfeng_checkin_activity_url";
const ACTIVITY_COOKIE_KEY = "shunfeng_checkin_activity_cookie";
const APP_KEY = "shunfeng_checkin_app_request";
const MCS_HOST = "https://mcs-mimp-web.sf-express.com";
const UCM_HOST = "https://ucmp.sf-express.com";
const DEVICE_ID = "4fb7848b-4464-b178";
const WX_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49 NetType/WIFI Language/zh_CN miniProgram/wxd4185d00bf7e08ac";

// Loon 插件参数以对象传入：$argument = { doTasks: true, tryAll: false }
// 抓取脚本由请求触发（有 $request），定时/手动签到没有 $request。
const ARGS = (typeof $argument !== "undefined" && $argument && typeof $argument === "object") ? $argument : {};
const MODE = (typeof $response !== "undefined" && $response) ? "diagresp" : (typeof $request !== "undefined" && $request && $request.url) ? (/(sfnewactivity|appOnLogin)/.test($request.url) ? "diagreq" : "capture") : "cron";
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
function capture(withDiag) {
  try {
    const headers = $request.headers || {};
    const lower = {};
    Object.keys(headers).forEach(function (k) { lower[k.toLowerCase()] = headers[k]; });
    const reqUrl = $request.url || "";

    const captured = {};
    const cookie = lower["cookie"] || "";
    cookie.split(";").forEach(function (pair) {
      const i = pair.indexOf("=");
      if (i === -1) return;
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (["_login_mobile_", "_login_user_id_"].indexOf(k) !== -1 && v) captured[k] = v; // 不抓 session，签到时现要链接换新
    });
    if (lower["suuid"]) captured.suuid = lower["suuid"];
    if (lower["deviceid"]) captured.deviceid = lower["deviceid"];

    // 登录跳转链接（activityRedirect / shareGiftReceiveRedirect / shareRedirect）直接存为长效链接，
    // 每次进积分页更新为最新一条；只记路径和参数名、不记参数值，首次抓到才通知
    if (/share\/(weChat|app)\/\w*Redirect/.test(reqUrl)) {
      try {
        const u = new URL(reqUrl);
        const names = [];
        u.searchParams.forEach(function (v, k) { if (names.indexOf(k) === -1) names.push(k); });
        log("抓到登录跳转链接 " + u.pathname + "，参数名：" + (names.join(",") || "无"));
      } catch (e) {}
      if (($persistentStore.read(LOGIN_URL_KEY) || "") !== reqUrl) {
        $persistentStore.write(reqUrl, LOGIN_URL_KEY);
        log("长效链接已更新");
        if (!$persistentStore.read(LOGIN_URL_KEY + "_notified")) {
          $persistentStore.write("1", LOGIN_URL_KEY + "_notified");
          notify("顺丰获取凭证", "长效链接已保存，签到时自动换新凭证。");
        }
      }
    }

    // sfnewactivity 接口地址（含 suuid 参数）存本地，签到时凭它现要新的签名链接
    if (/sfnewactivity/.test(reqUrl)) {
      if (($persistentStore.read(ACTIVITY_URL_KEY) || "") !== reqUrl) {
        $persistentStore.write(reqUrl, ACTIVITY_URL_KEY);
        log("生成链接接口已保存");
      }
      if (cookie && ($persistentStore.read(ACTIVITY_COOKIE_KEY) || "") !== cookie) {
        $persistentStore.write(cookie, ACTIVITY_COOKIE_KEY);
        const cnames = cookie.split(";").map(function (p) { return p.split("=")[0].trim(); }).filter(Boolean);
        log("生成链接 Cookie 已保存，名：" + cnames.join(","));
      }
    }

    // App 进会员页的 universalSign 请求（含 App 长期 token），存整条请求供签到重放
    if (/universalSign/.test(reqUrl)) {
      try {
        const b = JSON.parse($request.body || "{}");
        if (b && b.name === "mcs-mimp-web.sf-express.com" && lower["token"]) {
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
        } else {
          log("universalSign 非会员页或无 token，跳过");
        }
      } catch (e) { log("universalSign 解析失败"); }
    }

    if (Object.keys(captured).length) {
      // 写之前重新读最新存储再合并，只覆盖本次请求抓到的字段
      let fresh = {};
      try { fresh = JSON.parse($persistentStore.read(STORE_KEY) || "{}"); } catch (e) {}
      const oldSession = fresh.sessionId || fresh.JSESSIONID || "";
      const newSession = captured.sessionId || captured.JSESSIONID || "";
      const merged = Object.assign({}, fresh, captured);
      if (newSession && newSession !== oldSession) {
        // sessionId 变化（首次抓到或过期后重新抓到）时通知，10 分钟内只通知一次防刷屏
        const now = Date.now();
        if (!merged._notifiedAt || now - merged._notifiedAt > 10 * 60 * 1000) {
          merged._notifiedAt = now;
          notify("顺丰获取凭证", oldSession ? "凭证已更新。" : "凭证已抓齐，可关掉插件参数「开启获取凭证」。");
        }
      }
      $persistentStore.write(JSON.stringify(merged), STORE_KEY);
    }
  } catch (e) { log("抓取异常：" + (e && e.message ? e.message : e)); }
  if (withDiag) diagRequest();
  $done();
}


// ---------- 诊断：生成链接的接口结构（只记字段名/类型，不记值） ----------
function describeStructure(v, depth) {
  depth = depth || 0;
  if (v === null) return "null";
  if (Array.isArray(v)) return "array(" + v.length + ")" + (v.length && depth < 4 ? "[" + describeStructure(v[0], depth + 1) + "]" : "");
  const t = typeof v;
  if (t === "object") {
    if (depth >= 4) return "object";
    const parts = Object.keys(v).slice(0, 30).map(function (k) { return k + ":" + describeStructure(v[k], depth + 1); });
    return "{" + parts.join(", ") + "}";
  }
  if (t === "string") return "string(" + v.length + ")";
  return t;
}

function diagRequest() {
  try {
    const u = new URL($request.url || "");
    const qnames = [];
    u.searchParams.forEach(function (v, k) { if (qnames.indexOf(k) === -1) qnames.push(k); });
    log("[诊断] 请求 " + ($request.method || "?") + " " + u.pathname + "，查询参数名：" + (qnames.join(",") || "无"));
    log("[诊断] 请求头名：" + Object.keys($request.headers || {}).join(","));
    const body = $request.body || "";
    if (!body) { log("[诊断] 请求体：无"); return; }
    let parsed = null;
    try { parsed = JSON.parse(body); } catch (e) {}
    log("[诊断] 请求体结构：" + (parsed ? describeStructure(parsed) : "非JSON，长度 " + body.length));
  } catch (e) { log("[诊断] 请求诊断异常：" + (e && e.message ? e.message : e)); }
}

function diagResponse() {
  try {
    const u = new URL($request.url || "");
    log("[诊断] 响应 " + u.pathname + "，状态 " + ($response.status || "?") + "，响应头名：" + Object.keys($response.headers || {}).join(","));
    const body = typeof $response.body === "string" ? $response.body : "";
    log("[诊断] 响应体长度 " + body.length + "，含activityRedirect：" + (body.indexOf("activityRedirect") !== -1) + "，含shareGiftReceiveRedirect：" + (body.indexOf("shareGiftReceiveRedirect") !== -1));
    let parsed = null;
    try { parsed = JSON.parse(body); } catch (e) {}
    if (parsed) log("[诊断] 响应体结构：" + describeStructure(parsed));
  } catch (e) { log("[诊断] 响应诊断异常：" + (e && e.message ? e.message : e)); }
}

// ---------- MCS 引擎 ----------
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
  if (false && ((typeof tl.totalPoint === "number" && isFinite(tl.totalPoint)) || (typeof tl.totalPoint === "string" && /^\d+$/.test(tl.totalPoint.trim())))) lines.push("当前积分约 " + Number(tl.totalPoint));
  return {};
}

async function queryPoint(cred) {
  const viaSuuid = cred.suuid ? await queryPointBySuuid(cred) : null;
  if (viaSuuid != null) return viaSuuid;
  // suuid 过期时用新 session 查任务列表里的总积分
  const r = await mcsPost(cred, "memberNonactivity~integralTaskStrategyService", "queryPointTaskAndSignFromES", { channelType: "1" });
  const tp = r.json && r.json.obj && r.json.obj.totalPoint;
  if (typeof tp === "number" && isFinite(tp)) return tp;
  if (typeof tp === "string" && /^\d+$/.test(tp.trim())) return Number(tp.trim());
  return null;
}

async function queryPointBySuuid(cred) {
  const r = await get(UCM_HOST + "/cx-wechat-member/member/memGrade/queryPoint?flag=2", {
    "User-Agent": WX_UA,
    Accept: "application/json",
    appid: "wxapp-valid-0328",
    sign: "",
    noncestr: Math.random().toString(36).slice(2, 18),
    "wxapp-version": "V17.79",
    envversion: "release",
    xweb_xhr: "1",
    deviceid: cred.deviceid || DEVICE_ID,
    suuid: cred.suuid,
    Referer: "https://servicewechat.com/wxd4185d00bf7e08ac/738/page-frame.html",
  });
  const o = r.json && r.json.obj;
  if (!o || typeof o !== "object") { log("查积分返回结构：" + describeStructure(r.json)); return null; }
  const v = o.usablePoint != null ? o.usablePoint : o.point;
  if (typeof v === "number" && isFinite(v)) return v;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return Number(v.trim());
  log("查积分返回非纯数字，已忽略，结构：" + describeStructure(o));
  return null;
}

// 用长效登录链接换新 session，只改传入的 cred 对象、不写存储，调用方验证后再保存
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

// 凭 suuid 调用 sfnewactivity 现要一条新的签名链接，返回跳转地址或空
function fetchFreshLink(activityUrl) {
  return new Promise(function (resolve) {
    if (!activityUrl) return resolve("");
    const headers = { "User-Agent": WX_UA };
    const actCookie = $persistentStore.read(ACTIVITY_COOKIE_KEY) || "";
    if (actCookie) headers.Cookie = actCookie;
    log("现要链接带 Cookie：" + (actCookie ? "是" : "否"));
    $httpClient.get({ url: activityUrl, headers: headers, "auto-redirect": false, "auto-cookie": false }, function (error, response) {
      if (error || !response) { log("现要链接失败：" + (error || "无响应")); return resolve(""); }
      const loc = (response.headers && (response.headers["Location"] || response.headers["location"])) || "";
      let locInfo = "无";
      if (loc) {
        try {
          const lu = new URL(loc, activityUrl);
          const names = [];
          lu.searchParams.forEach(function (v, k) { if (names.indexOf(k) === -1) names.push(k); });
          locInfo = lu.hostname + lu.pathname + "，参数名：" + (names.join(",") || "无");
        } catch (e) { locInfo = "有（解析失败）"; }
      }
      log("现要链接响应状态：" + response.status + "，跳转：" + locInfo);
      resolve(loc || "");
    });
  });
}

// ---------- 主流程 ----------
async function main() {
  log("每日签到开始");
  let cred = {};
  try { cred = JSON.parse($persistentStore.read(STORE_KEY) || "{}"); } catch (e) {}
  // 长效链接单独存键；兼容 v1.4.5/1.4.6 的候选键，读到就迁移过来
  let loginUrl = $persistentStore.read(LOGIN_URL_KEY) || cred.loginUrl || "";
  if (!loginUrl) {
    loginUrl = $persistentStore.read(CANDIDATE_URL_KEY) || "";
    if (loginUrl) $persistentStore.write(loginUrl, LOGIN_URL_KEY);
  }
  cred.loginUrl = loginUrl;
  const activityUrl = $persistentStore.read(ACTIVITY_URL_KEY) || "";
  log("长效链接：" + (loginUrl ? "有" : "无") + "，生成链接接口：" + (activityUrl ? "有" : "无"));
  if (!cred.sessionId && !cred.JSESSIONID && !loginUrl && !activityUrl && !$persistentStore.read(APP_KEY)) {
    notify("顺丰签到失败", "还没抓到凭证：进顺丰小程序「我的 → 积分」停几秒再试。");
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
    if (!refreshed && activityUrl) {
      const fresh = await fetchFreshLink(activityUrl);
      if (fresh) refreshed = await refreshSession(cred, fresh);
    }
    if (!refreshed && loginUrl) refreshed = await refreshSession(cred, loginUrl);
    if (refreshed) $persistentStore.write(JSON.stringify(cred), STORE_KEY);
    if (cred.sessionId || cred.JSESSIONID) probe = await probeLogin();
    if (probe && probe.error) {
      notify("顺丰签到失败", "网络失败（" + probe.error + "），稍后手动运行重试。");
      $done();
      return;
    }
    if (!loginOk(probe)) {
      notify("顺丰签到失败", "凭证已失效：进顺丰小程序「我的 → 积分」重新抓一次。");
      $done();
      return;
    }

    const startPoint = await queryPoint(cred);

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
    if (point != null && startPoint != null && point >= startPoint) lines.push("本次共获取 +" + (point - startPoint) + " 分");
    if (point != null) lines.push("当前积分 " + point);

    notify("顺丰签到", lines.join("\n"));
  } catch (e) {
    notify("顺丰签到失败", "脚本异常：" + (e && e.message ? e.message : e));
  }
  $done();
}

if (MODE === "capture") {
  capture(false);
} else if (MODE === "diagreq") {
  capture(true);
} else if (MODE === "diagresp") {
  diagResponse();
  $done();
} else {
  main();
}
